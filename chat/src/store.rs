use super::*;
use pimp_core::agent::fold_turkish;
use std::{
    fs::{self, File},
    io::{BufReader, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

#[derive(Serialize)]
pub struct Conversation {
    pub id: Uuid,
    pub title: String,
    /// Unix milliseconds.
    pub created: u64,
    pub updated: u64,
    pub project: Option<String>,
    pub project_id: Option<Id>,
    #[serde(skip)]
    pub(crate) saved_project_id: Option<Id>,
    #[serde(skip)]
    pub(crate) project_application_id: Option<i32>,
    pub messages: Vec<Message>,
    #[serde(skip)]
    pub(crate) api: Option<api::Session>,
    #[serde(skip)]
    pub(crate) sessions: Vec<Session>,
    #[serde(skip)]
    pub(crate) claude_dir: Option<PathBuf>,
    #[serde(skip)]
    pub(crate) recorded_turns: Vec<RecordedTurn>,
    #[serde(skip)]
    pub(crate) rejected_history_files: BTreeSet<Uuid>,
}

// The disk representation includes provider state that the web view must never receive.
#[derive(Serialize, Deserialize)]
#[serde(remote = "Conversation", deny_unknown_fields)]
struct SavedConversation {
    id: Uuid,
    title: String,
    created: u64,
    updated: u64,
    #[serde(default, deserialize_with = "read_project", getter = "saved_project")]
    project: Option<Option<String>>,
    #[serde(
        default,
        rename = "project_id",
        skip_serializing_if = "Option::is_none"
    )]
    saved_project_id: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_application_id: Option<i32>,
    messages: Vec<Message>,
    api: Option<api::Session>,
    sessions: Vec<Session>,
    claude_dir: Option<PathBuf>,
    recorded_turns: Vec<RecordedTurn>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    rejected_history_files: BTreeSet<Uuid>,
}

fn saved_project(c: &Conversation) -> Option<Option<String>> {
    Some(c.project.clone())
}

// Only an absent field inherits the opening message's context.
fn read_project<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Option<String>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

impl From<SavedConversation> for Conversation {
    fn from(saved: SavedConversation) -> Self {
        Self {
            id: saved.id,
            title: saved.title,
            created: saved.created,
            updated: saved.updated,
            project: saved
                .project
                .unwrap_or_else(|| saved.messages.first().and_then(|m| m.context.clone())),
            project_id: None,
            saved_project_id: saved.saved_project_id,
            project_application_id: saved.project_application_id,
            messages: saved.messages,
            api: saved.api,
            sessions: saved.sessions,
            claude_dir: saved.claude_dir,
            recorded_turns: saved.recorded_turns,
            rejected_history_files: saved.rejected_history_files,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RecordedTurn {
    pub id: String,
    pub database: i32,
    pub message: usize,
}

impl Conversation {
    pub(crate) fn project_lookup(&self) -> ProjectLookup<'_> {
        self.project
            .as_deref()
            .map_or(ProjectLookup::General, |name| ProjectLookup::Saved {
                name,
                id: self.saved_project_id,
                application_id: self.project_application_id,
            })
    }

    pub(crate) fn refresh_changes(&mut self, database: Option<&ChatStore>) -> io::Result<()> {
        for message in &mut self.messages {
            message.change_ids.clear();
        }
        if let Some(database) = database {
            for turn in &self.recorded_turns {
                self.messages[turn.message].change_ids = database
                    .turn_change_ids(turn.database, &turn.id)
                    .map_err(io::Error::other)?;
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
struct SnapshotData<'a>(#[serde(with = "SavedConversation")] &'a Conversation);

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Session {
    pub backend: Backend,
    pub id: Uuid,
    pub seen: usize,
    /// The model chosen for the last successful turn. Empty means the program's default.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    /// Files the installed program may carry in this thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<BTreeSet<Uuid>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<MemoryReceipt>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub memory_pending: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Entry {
    Summary {
        id: Uuid,
        title: String,
        created: u64,
        updated: u64,
        project: Option<String>,
        unanswered: bool,
    },
    Damaged {
        id: Option<Uuid>,
        #[serde(skip)]
        file: PathBuf,
    },
}

type Stamp = (u64, i64, i64, u64);

#[derive(Serialize, Deserialize)]
struct CachedSummary {
    stamp: Stamp,
    entry: Entry,
}

pub struct Conversations {
    pub(crate) folder: PathBuf,
    pub programs: Programs,
    pub(crate) files: attachments::Files,
}

#[derive(Debug, Serialize)]
pub struct Deleted {
    pub remaining_programs: Vec<Backend>,
    pub remaining_files: bool,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) fn private(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir()
        || meta.uid() != rustix::process::geteuid().as_raw()
        || meta.mode() & 0o077 != 0
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub(crate) struct Lock(pub(crate) File);

impl Drop for Lock {
    fn drop(&mut self) {
        // A concurrent fork can hold a duplicate descriptor until exec.
        let _ = self.0.unlock();
    }
}

impl Conversations {
    pub fn new(folder: impl AsRef<Path>, programs: Programs) -> io::Result<Self> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&folder)?;
        private(folder.as_ref())?;
        let folder = folder.as_ref().canonicalize()?;
        let files = attachments::Files::new(
            folder
                .parent()
                .ok_or(io::ErrorKind::InvalidInput)?
                .join("files"),
        )?;
        Ok(Self {
            folder,
            programs,
            files,
        })
    }

    // Lock the directory inode. Locking a JSON file would lose the lock on rename.
    pub(crate) fn lock(&self) -> io::Result<Lock> {
        let dir = File::open(&self.folder)?;
        dir.try_lock()?;
        Ok(Lock(dir))
    }

    // Publish and remove summaries under a separate, short blocking lock.
    // A cache miss must never compete for the nonblocking turn lock.
    fn lock_summaries(&self) -> io::Result<Lock> {
        let file = File::options()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
            .open(self.folder.join(".summaries.lock"))?;
        file.lock()?;
        Ok(Lock(file))
    }

    fn path(&self, id: Uuid) -> PathBuf {
        self.folder.join(format!("{id}.json"))
    }

    pub fn create(&self) -> io::Result<Conversation> {
        let _lock = self.lock()?;
        let (mut c, mut file) = self.draft();
        file.save(&mut c)?;
        Ok(c)
    }

    pub(crate) fn draft(&self) -> (Conversation, Snapshot) {
        let c = Conversation {
            id: Uuid::new_v4(),
            title: String::new(),
            created: now(),
            updated: 0,
            project: None,
            project_id: None,
            saved_project_id: None,
            project_application_id: None,
            messages: vec![],
            api: None,
            sessions: vec![],
            claude_dir: None,
            recorded_turns: vec![],
            rejected_history_files: BTreeSet::new(),
        };
        let file = Snapshot::new(self.path(c.id), None);
        (c, file)
    }

    pub fn open(&self, id: Uuid) -> io::Result<Conversation> {
        let (mut c, _) = self.load(id)?;
        let database = if c.recorded_turns.is_empty() && c.project.is_none() {
            None
        } else {
            ChatStore::open(&self.programs.database).ok()
        };
        c.refresh_changes(database.as_ref())?;
        if let Some(db) = &database {
            c.recover_proposals(db)?;
        }
        if let Some(database) = &database
            && let Some((id, name)) = database
                .resolve_project(c.project_lookup())
                .map_err(io::Error::other)?
        {
            c.project = Some(name);
            c.project_id = Some(id);
        }
        Ok(c)
    }

    pub(crate) fn load(&self, id: Uuid) -> io::Result<(Conversation, Snapshot)> {
        let path = self.path(id);
        if !fs::symlink_metadata(&path)?.is_file() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let file = File::options()
            .read(true)
            .custom_flags(
                (rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32,
            )
            .open(&path)?;
        if !file.metadata()?.is_file() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let snapshot = Snapshot::new(path, Some(&file.metadata()?));
        let mut json = serde_json::Deserializer::from_reader(BufReader::new(file));
        let mut c =
            SavedConversation::deserialize(&mut json).map_err(|_| io::ErrorKind::InvalidData)?;
        json.end().map_err(|_| io::ErrorKind::InvalidData)?;
        if c.id != id
            || c.messages.len() % 2 != 0
            || c.messages
                .as_chunks::<2>()
                .0
                .iter()
                .any(|m| m[0].role != Role::User || m[1].role != Role::Assistant)
            || c.api.as_ref().is_some_and(|api| !api.valid(&c.messages))
            || c.sessions.iter().any(|s| s.seen > c.messages.len())
            || c.recorded_turns.iter().any(|turn| {
                c.messages
                    .get(turn.message)
                    .is_none_or(|msg| msg.role != Role::Assistant)
            })
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        for message in &mut c.messages {
            for note in &mut message.notes {
                note.to
                    .get_or_insert_with(|| message.text.encode_utf16().count());
            }
        }
        Ok((c, snapshot))
    }

    pub fn rename(&self, id: Uuid, title: &str) -> io::Result<()> {
        let _lock = self.lock()?;
        let title = title.trim();
        if title.is_empty() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let (mut c, mut snapshot) = self.load(id)?;
        c.title = title.to_owned();
        snapshot.write(&c)
    }

    // Cache only display metadata. A replaced or externally edited snapshot
    // invalidates its cache, including after a crash between the two writes.
    fn summary(&self, id: Uuid, query: &str) -> io::Result<Option<Entry>> {
        let path = self.path(id);
        let cache = path.with_extension("summary");
        if query.is_empty()
            && fs::symlink_metadata(&cache).is_ok_and(|m| m.is_file())
            && let Ok(data) = fs::read(&cache)
            && let Ok(CachedSummary { stamp, entry }) = serde_json::from_slice(&data)
            && matches!(entry, Entry::Summary {id: cached, ..} if cached == id)
            && stamp == Snapshot::stamp(&fs::symlink_metadata(path)?)
        {
            return Ok(Some(entry));
        }
        let (c, snapshot) = self.load(id)?;
        let matches = |text: &str| fold_turkish(text).contains(query);
        if !query.is_empty()
            && !matches(&c.title)
            && !c.messages.iter().any(|m| {
                matches(&m.text)
                    || m.questions
                        .iter()
                        .any(|q| matches(&q.title) || q.options.iter().any(|o| matches(o)))
                    || m.attachments.iter().any(|file| matches(&file.name))
            })
        {
            return Ok(None);
        }
        let entry = Entry::Summary {
            id,
            title: c.title,
            created: c.created,
            updated: c.updated,
            project: c.project,
            unanswered: c.messages.last().is_some_and(|m| !m.questions.is_empty()),
        };
        let cached = CachedSummary {
            stamp: snapshot.stamp.unwrap(),
            entry,
        };
        // Never recreate a deleted conversation's metadata or block a turn.
        if query.is_empty()
            && let Ok(mut tmp) = NamedTempFile::new_in(&self.folder)
            && serde_json::to_writer(&mut tmp, &cached).is_ok()
            && let Ok(_lock) = self.lock_summaries()
            && snapshot.check().is_ok()
        {
            let _ = tmp.persist(cache);
        }
        Ok(Some(cached.entry))
    }

    pub fn list(&self) -> io::Result<Vec<Entry>> {
        self.search("")
    }

    pub fn search(&self, query: &str) -> io::Result<Vec<Entry>> {
        self.search_until(query, || false)
    }

    pub fn search_until(
        &self,
        query: &str,
        cancelled: impl Fn() -> bool,
    ) -> io::Result<Vec<Entry>> {
        let query = fold_turkish(query.trim());
        let mut entries = vec![];
        for item in fs::read_dir(&self.folder)? {
            if cancelled() {
                return Ok(vec![]);
            }
            let path = item?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let id = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| Uuid::parse_str(s).ok())
                .filter(|&id| self.path(id) == path);
            match id.and_then(|id| self.summary(id, &query).ok()) {
                Some(Some(entry)) => entries.push(entry),
                None if query.is_empty() => entries.push(Entry::Damaged { id, file: path }),
                _ => {}
            }
        }
        entries.sort_by_key(|x| {
            std::cmp::Reverse(match x {
                Entry::Summary { updated, .. } => *updated,
                Entry::Damaged { .. } => 0,
            })
        });
        Ok(entries)
    }

    // Hold the file lock while deciding whether a file can be removed.
    // A damaged snapshot might contain a reference we cannot read.
    pub(crate) fn referenced(&self, except: Option<Uuid>) -> io::Result<Option<HashSet<Uuid>>> {
        let mut used = HashSet::new();
        for item in fs::read_dir(&self.folder)? {
            let path = item?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| Uuid::parse_str(s).ok())
                .filter(|&id| self.path(id) == path)
            else {
                return Ok(None);
            };
            if Some(id) == except {
                continue;
            }
            let Ok((c, _)) = self.load(id) else {
                return Ok(None);
            };
            used.extend(
                c.messages
                    .into_iter()
                    .flat_map(|m| m.attachments.into_iter().map(|file| file.id)),
            );
        }
        Ok(Some(used))
    }

    /// Returns any local copies whose removal could not be confirmed.
    pub fn delete(&self, id: Uuid) -> io::Result<Deleted> {
        let _lock = self.lock()?;
        let (c, snapshot) = self.load(id)?;
        let files: HashSet<_> = c
            .messages
            .iter()
            .flat_map(|m| m.attachments.iter().map(|file| file.id))
            .collect();
        let used = if files.is_empty() {
            Some(HashSet::new())
        } else {
            // The turn lock keeps all conversation references stable until deletion.
            let _files = self.files.lock()?;
            self.referenced(Some(id))?
        };
        let mut left = vec![];
        if c.claude_dir.is_some() && !claude::purge(&self.programs, &c) {
            left.push(Backend::Claude);
        }
        for session in c.sessions.iter().filter(|s| s.backend == Backend::Codex) {
            if codex::delete(&self.programs, session.id).is_err() && !left.contains(&Backend::Codex)
            {
                left.push(Backend::Codex);
            }
        }
        let _files = self.files.lock()?;
        let _summaries = self.lock_summaries()?;
        snapshot.check()?;
        if let Err(error) = fs::remove_file(self.path(id).with_extension("summary"))
            && error.kind() != io::ErrorKind::NotFound
        {
            return Err(error);
        }
        fs::remove_file(self.path(id))?;
        let mut remaining_files = File::open(&self.folder)
            .and_then(|dir| dir.sync_all())
            .is_err();
        if !files.is_empty() && !remaining_files {
            if let Some(used) = used {
                for file in files.difference(&used) {
                    remaining_files |= self.files.remove(*file).is_err();
                }
            } else {
                remaining_files = true;
            }
        }
        Ok(Deleted {
            remaining_programs: left,
            remaining_files,
        })
    }
}

// Detect external edits, including damage between successive streamed updates.
pub(crate) struct Snapshot {
    path: PathBuf,
    stamp: Option<Stamp>,
}

impl Snapshot {
    fn new(path: PathBuf, meta: Option<&fs::Metadata>) -> Self {
        Self {
            path,
            stamp: meta.map(Self::stamp),
        }
    }
    fn stamp(m: &fs::Metadata) -> Stamp {
        (m.ino(), m.ctime(), m.ctime_nsec(), m.len())
    }
    fn check(&self) -> io::Result<()> {
        if self.stamp.is_some_and(|stamp| {
            fs::symlink_metadata(&self.path)
                .map(|m| Self::stamp(&m))
                .ok()
                != Some(stamp)
        }) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(())
    }
    pub fn save(&mut self, c: &mut Conversation) -> io::Result<()> {
        c.updated = now().max(c.updated);
        self.write(c)
    }
    fn write(&mut self, c: &Conversation) -> io::Result<()> {
        let folder = self.path.parent().unwrap();
        let mut tmp = NamedTempFile::new_in(folder)?;
        tmp.write_all(&serde_json::to_vec(&SnapshotData(c))?)?;
        tmp.as_file().sync_all()?;
        self.check()?;
        let file = if self.stamp.is_some() {
            tmp.persist(&self.path)
        } else {
            tmp.persist_noclobber(&self.path)
        }?;
        self.stamp = Some(Self::stamp(&file.metadata()?));
        File::open(folder)?.sync_all()
    }
}
