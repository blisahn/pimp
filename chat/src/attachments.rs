use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use quick_xml::{
    NsReader, XmlVersion,
    events::Event as Xml,
    name::{Namespace, ResolveResult},
};
use rustix::fs::{AtFlags, Dir, Mode, OFlags, RenameFlags, open, openat, renameat_with, unlinkat};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    time::SystemTime,
};

const MB: usize = 1_000_000;
const MAX_FILE: usize = 10 * MB;
const IMAGE: usize = 3_500_000;
const PAGE: usize = MB;
pub(super) const PICTURES: usize = 20;
const TEXT: usize = 200_000;
const HEADER: usize = 2 * 1024 * 1024;
pub const MAX_ATTACHMENT_FRAME: usize = 4 + HEADER + MAX_FILE + PICTURES * PAGE;
const PRIVATE_DIR: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const READ_FILE: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);

fn file_error_code(code: &str) -> bool {
    matches!(
        code,
        "file_too_large"
            | "invalid_file"
            | "unsupported_file_type"
            | "invalid_image"
            | "invalid_image_format"
            | "image_too_large"
            | "invalid_base64_image"
            | "invalid_image_url"
            | "invalid_pdf"
            | "pdf_too_large"
            | "too_many_pdf_pages"
            | "request_too_large"
            | "invalidImage"
            | "invalidFile"
            | "fileTooLarge"
    )
}

pub(super) fn file_error(error: &Value) -> bool {
    error.as_str().is_some_and(file_error_code)
        || ["code", "type"]
            .iter()
            .any(|field| error[field].as_str().is_some_and(file_error_code))
        || ["status", "status_code", "statusCode", "httpStatusCode"]
            .iter()
            .any(|field| error[field].as_u64() == Some(413))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    Image,
    Pdf,
    Document,
    Text,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attachment {
    pub id: Uuid,
    pub name: String,
    pub kind: AttachmentKind,
    pub media_type: String,
    pub size: usize,
    pub pages: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentError {
    InvalidFrame,
    UnsupportedType,
    InvalidDocument,
    TooLarge,
    TooManyFiles,
    TooManyPages,
    Missing,
    NotStaged,
    NoPreview,
    EmptyMessage,
}

impl std::fmt::Display for AttachmentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for AttachmentError {}

impl From<AttachmentError> for io::Error {
    fn from(error: AttachmentError) -> Self {
        Self::new(io::ErrorKind::InvalidInput, error)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Budget {
    pub files: usize,
    pub bytes: usize,
    pub pages: u32,
}

impl Budget {
    pub const MESSAGE: Self = Self {
        files: 10,
        bytes: 20 * MB,
        pages: 100,
    };
    pub const API: Self = Self {
        files: usize::MAX,
        bytes: 30 * MB,
        pages: 100,
    };

    pub fn take(&mut self, file: &Attachment) -> std::result::Result<(), AttachmentError> {
        let files = self
            .files
            .checked_sub(1)
            .ok_or(AttachmentError::TooManyFiles)?;
        let bytes = self
            .bytes
            .checked_sub(file.size)
            .ok_or(AttachmentError::TooLarge)?;
        let pages = self
            .pages
            .checked_sub(file.pages.unwrap_or(0))
            .ok_or(AttachmentError::TooManyPages)?;
        *self = Self {
            files,
            bytes,
            pages,
        };
        Ok(())
    }

    pub fn intersect(self, other: Self) -> Self {
        Self {
            files: self.files.min(other.files),
            bytes: self.bytes.min(other.bytes),
            pages: self.pages.min(other.pages),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    name: String,
    size: usize,
    page_count: Option<u32>,
    text: Option<String>,
    pages: Vec<usize>,
}

struct Frame<'a> {
    header: Header,
    data: &'a [u8],
    pictures: Vec<&'a [u8]>,
}

impl<'a> Frame<'a> {
    fn read(bytes: &'a [u8]) -> io::Result<Self> {
        use AttachmentError::*;
        if bytes.len() > MAX_ATTACHMENT_FRAME {
            return Err(TooLarge.into());
        }
        let (len, rest) = bytes.split_first_chunk::<4>().ok_or(InvalidFrame)?;
        let len = u32::from_le_bytes(*len) as usize;
        if len > HEADER {
            return Err(TooLarge.into());
        }
        let (header, rest) = rest.split_at_checked(len).ok_or(InvalidFrame)?;
        let header: Header = serde_json::from_slice(header).map_err(|_| InvalidFrame)?;
        if header.size > MAX_FILE || header.pages.iter().any(|&n| n > PAGE) {
            return Err(TooLarge.into());
        }
        if header.pages.len() > PICTURES {
            return Err(TooManyPages.into());
        }
        let (data, mut rest) = rest.split_at_checked(header.size).ok_or(InvalidFrame)?;
        let mut pictures = Vec::with_capacity(header.pages.len());
        for &len in &header.pages {
            let (picture, tail) = rest.split_at_checked(len).ok_or(InvalidFrame)?;
            if image_type(picture) != Some("image/jpeg") {
                return Err(UnsupportedType.into());
            }
            pictures.push(picture);
            rest = tail;
        }
        if !rest.is_empty() {
            return Err(InvalidFrame.into());
        }
        Ok(Self {
            header,
            data,
            pictures,
        })
    }
}

#[derive(Deserialize, Serialize)]
struct Stored {
    file: Attachment,
    pictures: usize,
    truncated: bool,
}

fn name(text: &str) -> String {
    let tail = text.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = tail.chars().filter(|c| !c.is_control()).take(120).collect();
    let name = name.trim();
    if name.is_empty() || matches!(name, "." | "..") {
        "Attachment".into()
    } else {
        name.into()
    }
}

fn image_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16) == Some(b"IHDR") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"RIFF")
        && bytes.get(8..12) == Some(b"WEBP")
        && matches!(bytes.get(12..16), Some(b"VP8 " | b"VP8L" | b"VP8X"))
    {
        Some("image/webp")
    } else if bytes.len() >= 14 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        Some("image/gif")
    } else {
        None
    }
}

fn trim_text(mut text: String) -> (String, bool) {
    if let Some((offset, _)) = text.char_indices().nth(TEXT) {
        text.truncate(offset);
        (text, true)
    } else {
        (text, false)
    }
}

fn word_text(bytes: &[u8]) -> io::Result<String> {
    use AttachmentError::*;
    let mut zip = zip::ZipArchive::new(io::Cursor::new(bytes)).map_err(|_| InvalidDocument)?;
    let entry = zip
        .by_name("word/document.xml")
        .map_err(|_| InvalidDocument)?;
    if entry.size() > MAX_FILE as u64 {
        return Err(TooLarge.into());
    }
    let mut xml = vec![];
    entry
        .take(MAX_FILE as u64 + 1)
        .read_to_end(&mut xml)
        .map_err(|_| InvalidDocument)?;
    if xml.len() > MAX_FILE {
        return Err(TooLarge.into());
    }
    let xml = match xml.get(..2) {
        Some([0xff, 0xfe] | [0xfe, 0xff]) if xml.len().is_multiple_of(2) => {
            let units: Vec<_> = xml[2..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&pair| {
                    if xml[0] == 0xff {
                        u16::from_le_bytes(pair)
                    } else {
                        u16::from_be_bytes(pair)
                    }
                })
                .collect();
            String::from_utf16(&units).map_err(|_| InvalidDocument)?
        }
        _ => String::from_utf8(xml).map_err(|_| InvalidDocument)?,
    };
    let mut reader = NsReader::from_str(&xml);
    reader.config_mut().check_comments = true;
    let mut out = String::new();
    let mut depth = 0usize;
    let mut root = false;
    let mut text_depth = None;
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| InvalidDocument)?;
        let word = matches!(
            namespace,
            ResolveResult::Bound(Namespace(
                "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    | "http://purl.oclc.org/ooxml/wordprocessingml/main"
            ))
        );
        match event {
            Xml::Start(el) => {
                if depth == 0 {
                    if root || !word || el.local_name().as_ref() != "document" {
                        return Err(InvalidDocument.into());
                    }
                    root = true;
                }
                depth += 1;
                if word && el.local_name().as_ref() == "t" {
                    text_depth = Some(depth);
                }
            }
            Xml::End(el) => {
                if text_depth == Some(depth) {
                    text_depth = None;
                }
                if word && el.local_name().as_ref() == "p" {
                    out.push('\n');
                }
                depth = depth.checked_sub(1).ok_or(InvalidDocument)?;
            }
            Xml::Empty(el) if depth != 0 && word => match el.local_name().as_ref() {
                "tab" => out.push('\t'),
                "br" | "cr" => out.push('\n'),
                _ => {}
            },
            Xml::Text(text) if text_depth.is_some() => {
                out.push_str(&text.xml_content(XmlVersion::Implicit1_0))
            }
            Xml::CData(text) if text_depth.is_some() => {
                out.push_str(&text.xml_content(XmlVersion::Implicit1_0))
            }
            Xml::GeneralRef(reference) => {
                let resolved = reference.resolve_char_ref().map_err(|_| InvalidDocument)?;
                let token = reference.into_inner();
                let ch = resolved
                    .or_else(|| match token.as_ref() {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "apos" => Some('\''),
                        "quot" => Some('"'),
                        _ => None,
                    })
                    .ok_or(InvalidDocument)?;
                if text_depth.is_some() {
                    out.push(ch);
                }
            }
            Xml::DocType(_) => return Err(InvalidDocument.into()),
            Xml::Eof if root && depth == 0 => return Ok(out),
            Xml::Eof => return Err(InvalidDocument.into()),
            _ => {}
        }
    }
}

fn validate(frame: &Frame<'_>) -> io::Result<(Stored, Option<String>)> {
    use AttachmentError::*;
    use AttachmentKind::*;
    let data = frame.data;
    let (kind, media, max, text) = if let Some(media) = image_type(data) {
        (Image, media, IMAGE, None)
    } else if data.starts_with(b"%PDF-") {
        (
            Pdf,
            "application/pdf",
            MAX_FILE,
            Some(frame.header.text.clone().unwrap_or_default()),
        )
    } else if data.starts_with(b"PK\x03\x04") || data.starts_with(b"PK\x05\x06") {
        (
            Document,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            MAX_FILE,
            Some(word_text(data)?),
        )
    } else if data.len() <= MB {
        let text = std::str::from_utf8(data)
            .ok()
            .filter(|s| !s.contains('\0'))
            .ok_or(UnsupportedType)?;
        (Text, "text/plain", MB, Some(text.into()))
    } else if std::str::from_utf8(data).is_ok_and(|s| !s.contains('\0')) {
        return Err(TooLarge.into());
    } else {
        return Err(UnsupportedType.into());
    };
    if data.len() > max {
        return Err(TooLarge.into());
    }
    let pages = frame.header.page_count;
    if kind == Pdf {
        let pages = pages.ok_or(InvalidFrame)?;
        if !(1..=50).contains(&pages) || frame.pictures.len() > pages as usize {
            return Err(TooManyPages.into());
        }
    } else if pages.is_some() || frame.header.text.is_some() || !frame.pictures.is_empty() {
        return Err(InvalidFrame.into());
    }
    let (text, truncated) = match text {
        Some(text) => {
            let (text, cut) = trim_text(text);
            (Some(text), cut)
        }
        None => (None, false),
    };
    Ok((
        Stored {
            file: Attachment {
                id: Uuid::new_v4(),
                name: name(&frame.header.name),
                kind,
                media_type: media.into(),
                size: data.len(),
                pages,
            },
            pictures: frame.pictures.len(),
            truncated,
        },
        text,
    ))
}

pub(super) struct Files(PathBuf);

fn directory(dir: File) -> io::Result<File> {
    let meta = dir.metadata()?;
    if meta.uid() != rustix::process::geteuid().as_raw() || meta.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(dir)
}

fn component(dir: &File, name: &str, limit: usize) -> io::Result<(File, usize)> {
    let file = File::from(openat(dir, name, READ_FILE, Mode::empty())?);
    let meta = file.metadata()?;
    if !meta.is_file()
        || meta.uid() != rustix::process::geteuid().as_raw()
        || meta.mode() & 0o077 != 0
        || meta.len() > limit as u64
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok((file, meta.len() as usize))
}

fn read(dir: &File, name: &str, limit: usize) -> io::Result<Vec<u8>> {
    let (file, size) = component(dir, name, limit)?;
    let mut bytes = Vec::with_capacity(size);
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

fn write(dir: &File, name: &str, data: &[u8]) -> io::Result<()> {
    let mut file = File::from(openat(
        dir,
        name,
        OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW,
        Mode::RUSR | Mode::WUSR,
    )?);
    file.write_all(data)?;
    file.sync_all()
}

fn page(index: usize) -> String {
    format!("{index}.jpg")
}

impl Files {
    pub fn new(folder: PathBuf) -> io::Result<Self> {
        match fs::DirBuilder::new().mode(0o700).create(&folder) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        let files = Self(folder);
        files.root()?;
        Ok(files)
    }

    fn root(&self) -> io::Result<File> {
        directory(open(&self.0, PRIVATE_DIR, Mode::empty())?.into())
    }

    fn folder(root: &File, name: &str) -> io::Result<File> {
        directory(openat(root, name, PRIVATE_DIR, Mode::empty())?.into())
    }

    pub fn lock(&self) -> io::Result<store::Lock> {
        let file = File::from(openat(
            self.root()?,
            ".lock",
            OFlags::CREATE | OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
            Mode::RUSR | Mode::WUSR,
        )?);
        if !file.metadata()?.is_file() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        file.lock()?;
        Ok(store::Lock(file))
    }

    fn open(&self, id: Uuid) -> io::Result<(File, Stored)> {
        let dir = Self::folder(&self.root()?, &id.to_string())?;
        let meta: Stored = serde_json::from_slice(&read(&dir, "meta", 4096)?)?;
        if meta.file.id != id || meta.file.size > MAX_FILE || meta.pictures > PICTURES {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok((dir, meta))
    }

    pub fn stage(&self, bytes: &[u8]) -> io::Result<Attachment> {
        let frame = Frame::read(bytes)?;
        let (meta, text) = validate(&frame)?;
        let root = self.root()?;
        let temp = tempfile::Builder::new()
            .prefix(".stage-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(&self.0)?;
        let leaf = temp
            .path()
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap();
        let dir = Self::folder(&root, leaf)?;
        write(&dir, "data", frame.data)?;
        write(&dir, "meta", &serde_json::to_vec(&meta)?)?;
        if let Some(text) = text {
            write(&dir, "text", text.as_bytes())?;
        }
        for (index, picture) in frame.pictures.iter().enumerate() {
            write(&dir, &page(index), picture)?;
        }
        dir.sync_all()?;
        let _lock = self.lock()?;
        renameat_with(
            &root,
            leaf,
            &root,
            meta.file.id.to_string(),
            RenameFlags::NOREPLACE,
        )?;
        root.sync_all()?;
        Ok(meta.file)
    }

    pub fn select(&self, ids: &[Uuid]) -> io::Result<Vec<Attachment>> {
        if ids.len() > Budget::MESSAGE.files {
            return Err(AttachmentError::TooManyFiles.into());
        }
        let mut distinct = HashSet::new();
        let mut budget = Budget::MESSAGE;
        ids.iter()
            .filter(|id| distinct.insert(**id))
            .map(|&id| {
                let (dir, meta) = self.open(id).map_err(|_| AttachmentError::Missing)?;
                budget.take(&meta.file)?;
                // Verify every component before publishing a new reference.
                let file = &meta.file;
                let verified = (|| -> io::Result<()> {
                    if component(&dir, "data", file.size)?.1 != file.size {
                        return Err(io::ErrorKind::InvalidData.into());
                    }
                    if file.kind != AttachmentKind::Image {
                        component(&dir, "text", TEXT * 4)?;
                    }
                    for n in 0..meta.pictures {
                        component(&dir, &page(n), PAGE)?;
                    }
                    Ok(())
                })();
                verified.map_err(|_| AttachmentError::Missing)?;
                Ok(meta.file)
            })
            .collect()
    }

    pub fn preview(&self, id: Uuid) -> io::Result<Vec<u8>> {
        let (dir, meta) = self.open(id).map_err(|_| AttachmentError::Missing)?;
        match meta.file.kind {
            AttachmentKind::Image => read(&dir, "data", IMAGE),
            AttachmentKind::Pdf if meta.pictures != 0 => read(&dir, &page(0), PAGE),
            _ => Err(AttachmentError::NoPreview.into()),
        }
    }

    fn remove_at(root: &File, leaf: &str) -> io::Result<()> {
        let dir = match Self::folder(root, leaf) {
            Ok(dir) => dir,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        for item in Dir::read_from(&dir)? {
            let item = item?;
            let name = item.file_name();
            if !matches!(name.to_bytes(), b"." | b"..") {
                unlinkat(&dir, name, AtFlags::empty())?;
            }
        }
        unlinkat(root, leaf, AtFlags::REMOVEDIR)?;
        Ok(())
    }

    pub fn remove(&self, id: Uuid) -> io::Result<()> {
        let root = self.root()?;
        Self::remove_at(&root, &id.to_string())?;
        root.sync_all()
    }

    fn sweep(&self, used: &HashSet<Uuid>, now: SystemTime) -> io::Result<()> {
        let root = self.root()?;
        for item in Dir::read_from(&root)? {
            let item = item?;
            let Ok(leaf) = item.file_name().to_str() else {
                continue;
            };
            if let Ok(id) = Uuid::parse_str(leaf) {
                if used.contains(&id) || id.to_string() != leaf {
                    continue;
                }
            } else if !leaf.starts_with(".stage-") {
                continue;
            }
            let Ok(dir) = Self::folder(&root, leaf) else {
                continue;
            };
            let age = dir
                .metadata()?
                .modified()
                .ok()
                .and_then(|at| now.duration_since(at).ok());
            if age.is_some_and(|age| age > Duration::from_secs(24 * 60 * 60)) {
                // One damaged directory must not prevent cleanup of other files.
                let _ = Self::remove_at(&root, leaf);
            }
        }
        root.sync_all()
    }
}

impl Conversations {
    pub fn attach(&self, frame: &[u8]) -> io::Result<Attachment> {
        self.files.stage(frame)
    }

    pub fn attachment(&self, id: Uuid) -> io::Result<Vec<u8>> {
        self.files.preview(id)
    }

    pub fn discard(&self, id: Uuid) -> io::Result<()> {
        let _lock = self.files.lock()?;
        if self.referenced(None)?.is_none_or(|used| used.contains(&id)) {
            return Err(AttachmentError::NotStaged.into());
        }
        self.files.remove(id)
    }

    pub fn cleanup_attachments(&self, now: SystemTime) -> io::Result<()> {
        let _lock = self.files.lock()?;
        if let Some(used) = self.referenced(None)? {
            self.files.sweep(&used, now)?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub(super) enum Wire {
    Codex,
    Claude,
    OpenAi,
    Anthropic,
}

impl Wire {
    pub fn text(self, text: String) -> Value {
        json!({"type":if matches!(self, Self::OpenAi) { "input_text" } else { "text" }, "text":text})
    }

    fn binary(self, file: &Attachment, bytes: &[u8]) -> Value {
        let encoded = STANDARD.encode(bytes);
        let media = &file.media_type;
        match (self, file.kind) {
            (Self::Codex, AttachmentKind::Image) => {
                json!({"type":"image","url":format!("data:{media};base64,{encoded}")})
            }
            (Self::OpenAi, AttachmentKind::Image) => {
                json!({"type":"input_image","image_url":format!("data:{media};base64,{encoded}")})
            }
            (Self::OpenAi, AttachmentKind::Pdf) => {
                json!({"type":"input_file","filename":file.name,"file_data":format!("data:{media};base64,{encoded}")})
            }
            (Self::Claude | Self::Anthropic, _) => json!({
                "type":if file.kind == AttachmentKind::Pdf { "document" } else { "image" },
                "source":{"type":"base64","media_type":media,"data":encoded}
            }),
            _ => unreachable!(),
        }
    }
}

impl Files {
    pub fn blocks(
        &self,
        file: &Attachment,
        wire: Wire,
        pictures_left: &mut usize,
    ) -> (Vec<Value>, bool) {
        match self.read_blocks(file, wire, pictures_left) {
            Ok(blocks) => (blocks, true),
            Err(_) => (
                vec![wire.text(format!(
                    "Attachment {} is missing or unreadable.",
                    json!(file.name)
                ))],
                false,
            ),
        }
    }

    fn read_blocks(
        &self,
        file: &Attachment,
        wire: Wire,
        pictures_left: &mut usize,
    ) -> io::Result<Vec<Value>> {
        use AttachmentKind::*;
        let (dir, meta) = self.open(file.id)?;
        if &meta.file != file {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if matches!(file.kind, Image | Pdf) && !(file.kind == Pdf && matches!(wire, Wire::Codex)) {
            let bytes = read(&dir, "data", file.size)?;
            if bytes.len() != file.size {
                return Err(io::ErrorKind::InvalidData.into());
            }
            return Ok(vec![
                wire.text(format!("Attachment name (quoted): {}", json!(file.name))),
                wire.binary(file, &bytes),
            ]);
        }
        if component(&dir, "data", file.size)?.1 != file.size {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let text = String::from_utf8(read(&dir, "text", TEXT * 4)?).map_err(io::Error::other)?;
        let mut blocks = vec![wire.text(format!(
            "Attachment (quoted JSON){}: {}",
            if meta.truncated {
                ", text truncated at 200,000 characters"
            } else {
                ""
            },
            json!({"name":file.name, "text":text})
        ))];
        if file.kind == Pdf {
            let count = meta.pictures.min(*pictures_left);
            for index in 0..count {
                let bytes = read(&dir, &page(index), PAGE)?;
                let picture = Attachment {
                    kind: Image,
                    media_type: "image/jpeg".into(),
                    ..file.clone()
                };
                blocks.push(wire.binary(&picture, &bytes));
            }
            if count < file.pages.unwrap_or_default() as usize {
                blocks.push(wire.text(format!(
                    "Only the first {count} page pictures of {} are included.",
                    json!(file.name)
                )));
            }
            *pictures_left -= count;
        }
        Ok(blocks)
    }
}

#[cfg(test)]
pub(crate) fn test_frame(header: Value, bytes: &[u8], pictures: &[&[u8]]) -> Vec<u8> {
    let mut header = header;
    header["size"] = json!(bytes.len());
    header["pages"] = json!(pictures.iter().map(|p| p.len()).collect::<Vec<_>>());
    let header = serde_json::to_vec(&header).unwrap();
    let mut frame = (header.len() as u32).to_le_bytes().to_vec();
    frame.extend(header);
    frame.extend(bytes);
    for picture in pictures {
        frame.extend_from_slice(picture);
    }
    frame
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn error(error: io::Error) -> AttachmentError {
        *error
            .get_ref()
            .unwrap()
            .downcast_ref::<AttachmentError>()
            .unwrap()
    }

    fn inspect(bytes: &[u8]) -> io::Result<(Stored, Option<String>)> {
        validate(&Frame::read(bytes)?)
    }

    fn zip_document(xml: &str) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(io::Cursor::new(vec![]));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        writer.start_file("word/document.xml", opts).unwrap();
        writer.write_all(xml.as_bytes()).unwrap();
        writer.start_file("word/comments.xml", opts).unwrap();
        writer.write_all(b"Never extracted").unwrap();
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn frames_are_exact_and_types_come_from_content() {
        use AttachmentError::*;
        let mut frame = test_frame(
            json!({"name":"C:\\private\\guide\u{7}.pdf"}),
            b"plain words",
            &[],
        );
        let (meta, _) = inspect(&frame).unwrap();
        assert_eq!(meta.file.kind, AttachmentKind::Text);
        assert_eq!(meta.file.name, "guide.pdf");
        assert_eq!(meta.file.pages, None);
        frame.push(0);
        assert_eq!(error(inspect(&frame).err().unwrap()), InvalidFrame);
        assert_eq!(
            error(inspect(&frame[..frame.len() - 2]).err().unwrap()),
            InvalidFrame
        );
        for bytes in [b"\0binary".as_slice(), &[255, 0, 1], b"\xff\xd8"] {
            let frame = test_frame(json!({"name":"looks-like-an-image.png"}), bytes, &[]);
            assert_eq!(error(inspect(&frame).err().unwrap()), UnsupportedType);
        }
        let frame = test_frame(json!({"name":"a.png","text":"forged text"}), b"hello", &[]);
        assert_eq!(error(inspect(&frame).err().unwrap()), InvalidFrame);
        let frame = test_frame(json!({"name":"x".repeat(200)}), b"hello", &[]);
        assert_eq!(inspect(&frame).unwrap().0.file.name.len(), 120);
    }

    #[test]
    fn limits_bound_file_bytes_page_claims_and_extracted_text() {
        use AttachmentError::*;
        let pdf = |count, pictures: &[&[u8]]| {
            test_frame(
                json!({"name":"guide","page_count":count, "text":"😀".repeat(TEXT + 1)}),
                b"%PDF-1.7\n",
                pictures,
            )
        };
        let jpeg = b"\xff\xd8\xff\xe0\xff\xd9".as_slice();
        let (meta, text) = inspect(&pdf(50, &[jpeg; 20])).unwrap();
        assert!(meta.truncated);
        assert_eq!(text.unwrap().chars().count(), TEXT);
        assert_eq!(error(inspect(&pdf(51, &[])).err().unwrap()), TooManyPages);
        assert_eq!(
            error(inspect(&pdf(10, &[jpeg; 11])).err().unwrap()),
            TooManyPages
        );
        assert_eq!(
            error(inspect(&pdf(50, &[jpeg; 21])).err().unwrap()),
            TooManyPages
        );
        assert_eq!(
            error(inspect(&pdf(1, &[b"non-JPEG"])).err().unwrap()),
            UnsupportedType
        );
        assert_eq!(
            error(inspect(&pdf(1, &[&vec![0; PAGE + 1]])).err().unwrap()),
            TooLarge
        );
        for (marker, end, max) in [
            (b"%PDF-1.7".as_slice(), b"".as_slice(), MAX_FILE),
            (
                b"\xff\xd8\xff\xe0".as_slice(),
                b"\xff\xd9".as_slice(),
                IMAGE,
            ),
            (b"abcd".as_slice(), b"".as_slice(), MB),
        ] {
            let mut bytes = marker.to_vec();
            bytes.resize(max + 1 - end.len(), b'x');
            bytes.extend_from_slice(end);
            let frame = test_frame(json!({"name":"file"}), &bytes, &[]);
            assert_eq!(error(inspect(&frame).err().unwrap()), TooLarge);
        }
        for (bytes, expected) in [
            (
                b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".as_slice(),
                "image/png",
            ),
            (b"RIFF0000WEBPVP8L".as_slice(), "image/webp"),
            (b"GIF89a00000000".as_slice(), "image/gif"),
        ] {
            let frame = test_frame(json!({"name":"file"}), bytes, &[]);
            assert_eq!(inspect(&frame).unwrap().0.file.media_type, expected);
        }
    }

    #[test]
    fn word_reads_only_bounded_document_xml_and_rejects_entities() {
        const DOC: &str = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#;
        let frame = |xml| test_frame(json!({"name":"paper"}), &zip_document(xml), &[]);
        let xml = format!(
            "{DOC}<w:p><w:t>One &amp; &#50;</w:t><w:tab/><w:t>Three</w:t></w:p></w:document>"
        );
        let (meta, text) = inspect(&frame(&xml)).unwrap();
        assert_eq!(meta.file.kind, AttachmentKind::Document);
        assert_eq!(text.as_deref(), Some("One & 2\tThree\n"));
        assert_eq!(
            error(
                inspect(&frame("<document><t>fake</t></document>"))
                    .err()
                    .unwrap()
            ),
            AttachmentError::InvalidDocument
        );
        let dtd = format!(
            r#"<!DOCTYPE w:document [<!ENTITY leak SYSTEM "file:///fictional">]>{DOC}<w:t>&leak;</w:t></w:document>"#
        );
        assert_eq!(
            error(inspect(&frame(&dtd)).err().unwrap()),
            AttachmentError::InvalidDocument
        );
        let large = format!("{DOC}<w:t>{}</w:t></w:document>", "x".repeat(MAX_FILE));
        assert_eq!(
            error(inspect(&frame(&large)).err().unwrap()),
            AttachmentError::TooLarge
        );
    }

    #[test]
    fn file_and_page_previews_refuse_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let files = Files::new(dir.path().join("files")).unwrap();
        let jpeg = b"\xff\xd8\xff\xe0\xff\xd9";
        let pdf = files
            .stage(&test_frame(
                json!({"name":"paper","page_count":1}),
                b"%PDF-1.7",
                &[jpeg],
            ))
            .unwrap();
        let path = files.0.join(pdf.id.to_string());
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o700);
        assert_eq!(
            fs::metadata(path.join("data")).unwrap().mode() & 0o777,
            0o600
        );
        assert_eq!(files.preview(pdf.id).unwrap(), jpeg);
        let fake = dir.path().join("other");
        fs::write(&fake, jpeg).unwrap();
        fs::remove_file(path.join("0.jpg")).unwrap();
        symlink(&fake, path.join("0.jpg")).unwrap();
        assert!(files.preview(pdf.id).is_err());
        let moved = dir.path().join("moved");
        fs::rename(&path, &moved).unwrap();
        symlink(&moved, &path).unwrap();
        assert!(files.preview(pdf.id).is_err());
        assert!(files.remove(pdf.id).is_err());
        assert!(moved.join("data").is_file());
    }
}
