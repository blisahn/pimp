//! Daily copies and replacement of a closed database (ADR 0016).

use crate::{Error, Result, Store, migration, model::Snapshot};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const DAILY_LIMIT: usize = 14;
const BEFORE_RESTORE_LIMIT: usize = 5;
const RETRY_DELAY: Duration = Duration::from_secs(600);
const DAY_FORMAT: &str = "%Y-%m-%d";
const TIMESTAMP_FORMAT: &str = "%Y%m%dT%H%M%S%.9fZ";
const SIDECARS: [&str; 3] = ["-wal", "-shm", "-journal"];

type BackupResult<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Serialize)]
pub struct DailyBackup {
    pub day: NaiveDate,
    pub size: u64,
}

#[derive(Serialize)]
pub struct BackupStatus {
    pub backups: Vec<DailyBackup>,
    pub last_failure: bool,
}

#[derive(Default)]
pub struct DailyBackups {
    failed_at: Option<Instant>,
}

impl DailyBackups {
    pub fn after_snapshot(&mut self, store: &Store, path: &Path, snapshot: &Snapshot) {
        if !snapshot.areas.is_empty() {
            self.ensure(store, path, snapshot.local_date);
        }
    }

    pub(crate) fn ensure(&mut self, store: &Store, path: &Path, day: NaiveDate) {
        self.run(Instant::now(), || store.backup_daily(path, day));
    }

    fn run(&mut self, now: Instant, backup: impl FnOnce() -> Result<()>) {
        if self.failed_at.is_some_and(|at| now - at < RETRY_DELAY) {
            return;
        }
        self.failed_at = backup().err().map(|_| now);
    }

    pub fn status(&self, path: &Path) -> Result<BackupStatus> {
        Ok(BackupStatus {
            backups: list(path).map_err(Error::BackupOperation)?,
            last_failure: self.failed_at.is_some(),
        })
    }
}

impl Store {
    pub fn backup_daily(&self, path: &Path, day: NaiveDate) -> Result<()> {
        write_daily(&self.db, path, day).map_err(Error::BackupOperation)
    }
}

fn folder(path: &Path) -> PathBuf {
    path.with_file_name("backups")
}

fn daily_name(day: NaiveDate) -> String {
    format!("pimp-{}.db", day.format(DAY_FORMAT))
}

fn daily_day(name: &str) -> Option<NaiveDate> {
    let day =
        NaiveDate::parse_from_str(name.strip_prefix("pimp-")?.strip_suffix(".db")?, DAY_FORMAT)
            .ok()?;
    (name.len() == 18 && daily_name(day) == name).then_some(day)
}

fn restore_timestamp(name: &str) -> Option<NaiveDateTime> {
    let stamp = name.strip_prefix("before-restore-")?.strip_suffix(".db")?;
    let time = NaiveDateTime::parse_from_str(stamp, TIMESTAMP_FORMAT).ok()?;
    (time.format(TIMESTAMP_FORMAT).to_string() == stamp).then_some(time)
}

fn matching_files<T: Ord>(
    folder: &Path,
    parse: impl Fn(&str) -> Option<T>,
) -> io::Result<Vec<(T, PathBuf)>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Ok(Vec::new());
        }
        Err(error) => return Err(error),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry?;
        if let Some(key) = entry.file_name().to_str().and_then(&parse)
            && entry.file_type()?.is_file()
        {
            files.push((key, entry.path()));
        }
    }
    files.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    Ok(files)
}

fn list(path: &Path) -> BackupResult<Vec<DailyBackup>> {
    matching_files(&folder(path), daily_day)?
        .into_iter()
        .map(|(day, file)| {
            Ok(DailyBackup {
                day,
                size: fs::metadata(file)?.len(),
            })
        })
        .collect()
}

fn write_daily(db: &Connection, path: &Path, day: NaiveDate) -> BackupResult<()> {
    if !db.query_row("SELECT EXISTS(SELECT 1 FROM areas)", [], |row| {
        row.get::<_, bool>(0)
    })? {
        return Ok(());
    }
    let folder = folder(path);
    let name = daily_name(day);
    if daily_day(&name).is_none() {
        return Err("Invalid backup day.".into());
    }
    let destination = folder.join(name);
    match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err("Backup destination is occupied.".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            fs::create_dir_all(&folder)?;
            let temporary = tempfile::NamedTempFile::new_in(&folder)?;
            vacuum(db, temporary.path())?;
            match temporary.persist_noclobber(&destination) {
                Ok(_) => {}
                Err(error)
                    if error.error.kind() == ErrorKind::AlreadyExists && destination.is_file() => {}
                Err(error) => return Err(error.into()),
            }
        }
        Err(error) => return Err(error.into()),
    }
    sync_dir(&folder)?;
    prune(&folder, daily_day, DAILY_LIMIT, &destination)
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(test)]
    tests::ON_SYNC.with_borrow_mut(|hook| hook(dir))?;
    Ok(())
}

fn remove_copy(path: &Path) -> io::Result<()> {
    remove_if_present(path)?;
    for suffix in SIDECARS {
        remove_if_present(&sidecar(path, suffix))?;
    }
    Ok(())
}

fn prune<T: Ord>(
    folder: &Path,
    parse: impl Fn(&str) -> Option<T>,
    limit: usize,
    keep: &Path,
) -> BackupResult<()> {
    for (_, old) in matching_files(folder, parse)?
        .into_iter()
        .filter(|(_, path)| path != keep)
        .skip(limit - 1)
    {
        remove_copy(&old)?;
    }
    Ok(())
}

fn read_only(path: &Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

fn vacuum(db: &Connection, destination: &Path) -> BackupResult<()> {
    migration::vacuum_into(db, destination.to_str().ok_or("Invalid backup path.")?)?;
    File::open(destination)?.sync_all()?;
    Ok(())
}

fn check(db: &Connection) -> BackupResult<()> {
    let integrity: String = db.pragma_query_value(None, "integrity_check", |r| r.get(0))?;
    let version: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if integrity != "ok"
        || !(1..=migration::VERSION).contains(&version)
        || db.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err("Invalid or unsupported backup database.".into());
    }
    Ok(())
}

pub(crate) fn create_private(path: &Path) -> io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

fn copy(source: &Path, destination: &Path) -> io::Result<()> {
    let mut input = File::open(source)?;
    let mut output = create_private(destination)?;
    io::copy(&mut input, &mut output)?;
    output.sync_all()
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    name.into()
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn save_current(path: &Path, now: DateTime<Utc>) -> BackupResult<Option<PathBuf>> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
        Ok(metadata) if !metadata.is_file() => return Err("Database path is occupied.".into()),
        Ok(_) => {}
    }
    let folder = folder(path);
    let staging = tempfile::tempdir_in(&folder)?;
    let staged = staging.path().join("current.db");
    let mut stamp = now;
    let destination = loop {
        let candidate = folder.join(format!(
            "before-restore-{}.db",
            stamp.format(TIMESTAMP_FORMAT)
        ));
        if !candidate.try_exists()? {
            break candidate;
        }
        stamp += chrono::TimeDelta::nanoseconds(1);
    };
    let mut copied = Vec::new();
    // Even a read-only SQLite connection can update the shared-memory file.
    for suffix in SIDECARS {
        match copy(&sidecar(path, suffix), &sidecar(&staged, suffix)) {
            Ok(()) => copied.push(suffix),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let vacuumed = tempfile::NamedTempFile::new_in(staging.path())?;
    if read_only(path)
        .ok()
        .is_some_and(|db| vacuum(&db, vacuumed.path()).is_ok())
    {
        vacuumed.persist(&staged)?;
        copied.clear();
    } else {
        copy(path, &staged)?;
    }
    // Publish the main file last so a raw copy is only complete with all its sidecars.
    let mut published = Vec::new();
    let publish = (|| -> io::Result<()> {
        for suffix in copied {
            fs::rename(sidecar(&staged, suffix), sidecar(&destination, suffix))?;
            published.push(suffix);
        }
        fs::rename(&staged, &destination)
    })();
    if let Err(error) = publish {
        for suffix in published {
            let _ = remove_if_present(&sidecar(&destination, suffix));
        }
        return Err(error.into());
    }
    Ok(Some(destination))
}

fn fold_wal(db: &Connection) -> BackupResult<()> {
    let checkpoint: (i64, i64, i64) =
        db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
    // A successful truncate leaves zero frames. Outside WAL mode SQLite returns -1.
    if !matches!(checkpoint, (0, 0, 0) | (0, -1, -1)) {
        return Err("Could not checkpoint the database.".into());
    }
    let mode: String = db.query_row("PRAGMA journal_mode=DELETE", [], |row| row.get(0))?;
    if mode != "delete" {
        return Err("Could not leave WAL mode.".into());
    }
    Ok(())
}

fn data_dir(path: &Path) -> &Path {
    path.parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

/// The caller must close any desktop store. Assistant calls are handled by the lock.
pub fn restore(path: &Path, day: NaiveDate, now: DateTime<Utc>) -> Result<Store> {
    let mut current = None;
    restore_store(&mut current, path, day, now)?;
    Ok(current.expect("a successful restore opens the store"))
}

/// Keep the open store and its undo token until validation has succeeded.
pub fn restore_store(
    current: &mut Option<Store>,
    path: &Path,
    day: NaiveDate,
    now: DateTime<Utc>,
) -> Result<()> {
    let staging = prepare(path, day, now).map_err(Error::BackupOperation)?;
    // Before the open store is closed: when an assistant is busy, nothing changes.
    let _lock = crate::lock::acquire(path, true)?;
    let was_open = current.is_some();
    drop(current.take());
    match swap(path, staging, now) {
        Ok(store) => {
            *current = Some(store);
            Ok(())
        }
        Err(error) => {
            if was_open {
                *current = Store::open(path).ok();
            }
            Err(Error::BackupOperation(error))
        }
    }
}

fn prepare(path: &Path, day: NaiveDate, now: DateTime<Utc>) -> BackupResult<tempfile::TempDir> {
    let name = daily_name(day);
    if daily_day(&name).is_none() {
        return Err("Invalid backup day.".into());
    }
    let source = folder(path).join(name);
    if !fs::symlink_metadata(&source)?.is_file() {
        return Err("Backup is not a regular file.".into());
    }

    let staging = tempfile::tempdir_in(data_dir(path))?;
    let candidate = staging.path().join("restore.db");
    copy(&source, &candidate)?;
    // SQLite rebuilds shared memory from the copied WAL.
    for suffix in ["-wal", "-journal"] {
        let file = sidecar(&source, suffix);
        match fs::symlink_metadata(&file) {
            Ok(metadata) if metadata.is_file() => copy(&file, &sidecar(&candidate, suffix))?,
            Ok(_) => return Err("Invalid backup sidecar.".into()),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let db = Connection::open(&candidate)?;
    fold_wal(&db)?;
    check(&db)?;
    drop(db);
    // Run the normal migration and verify the app can read the staged database
    // before touching the live database.
    let store = Store::open(&candidate)?;
    store.snapshot(now, chrono_tz::UTC)?;
    fold_wal(&store.db)?;
    drop(store);
    File::open(&candidate)?.sync_all()?;
    Ok(staging)
}

// Only corruption permits moving sidecars separately. A lock or I/O error
// must abort the swap while the original database is still in place.
fn consolidate_current(path: &Path) -> BackupResult<Option<i32>> {
    use rusqlite::ErrorCode::{DatabaseCorrupt, NotADatabase};
    let opened =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).and_then(|db| {
            db.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))?;
            Ok(db)
        });
    match opened {
        Ok(db) => {
            fold_wal(&db)?;
            Ok(Some(application_id(&db)?))
        }
        Err(e) if matches!(e.sqlite_error_code(), Some(DatabaseCorrupt | NotADatabase)) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn swap(path: &Path, staging: tempfile::TempDir, now: DateTime<Utc>) -> BackupResult<Store> {
    let candidate = staging.path().join("restore.db");
    let previous = staging.path().join("previous.db");
    let saved = save_current(path, now)?;
    let mut moved = Vec::new();
    let mut replaced = false;
    let result = (|| -> BackupResult<Store> {
        let live_id = if saved.is_some() {
            sync_dir(&folder(path))?;
            let consolidated = consolidate_current(path)?;
            copy(path, &previous)?;
            consolidated
        } else {
            None
        };
        renew_application_id(live_id, &candidate)?;
        if live_id.is_none() {
            for suffix in SIDECARS {
                match fs::rename(sidecar(path, suffix), sidecar(&previous, suffix)) {
                    Ok(()) => moved.push(suffix),
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    Err(error) => return Err(error.into()),
                }
            }
        }
        fs::rename(&candidate, path)?;
        replaced = true;
        sync_dir(data_dir(path))?;
        Ok(Store::open(path)?)
    })();
    if result.is_err() {
        let rollback = (|| -> io::Result<()> {
            if replaced {
                for suffix in SIDECARS {
                    remove_if_present(&sidecar(path, suffix))?;
                }
                if saved.is_some() {
                    fs::rename(&previous, path)?;
                } else {
                    fs::remove_file(path)?;
                }
            }
            let changed = replaced || !moved.is_empty();
            for suffix in moved {
                fs::rename(sidecar(&previous, suffix), sidecar(path, suffix))?;
            }
            if changed {
                sync_dir(data_dir(path))?;
            }
            Ok(())
        })();
        if let Err(error) = rollback {
            // Keep the original files available if the filesystem also rejects rollback.
            let _ = staging.keep();
            return Err(error.into());
        }
        if let Some(saved) = saved
            && path.is_file()
        {
            remove_copy(&saved)?;
        }
    } else if let Some(saved) = saved {
        // The replacement is committed. A cleanup error cannot undo it.
        let _ = prune(
            &folder(path),
            restore_timestamp,
            BEFORE_RESTORE_LIMIT,
            &saved,
        );
    }
    result
}

pub(crate) fn application_id(db: &Connection) -> Result<i32> {
    Ok(db.pragma_query_value(None, "application_id", |r| r.get(0))?)
}

fn renew_application_id(live: Option<i32>, candidate: &Path) -> BackupResult<()> {
    let db = Connection::open(candidate)?;
    assign_application_id(&db, live)?;
    drop(db);
    File::open(candidate)?.sync_all()?;
    Ok(())
}

pub(crate) fn assign_application_id(db: &Connection, live: Option<i32>) -> Result<()> {
    let previous = application_id(db)?;
    loop {
        let id = db.query_row("SELECT random() & 2147483647", [], |r| r.get::<_, i32>(0))?;
        if id != 0 && Some(id) != live && id != previous {
            db.pragma_update(None, "application_id", id)?;
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type SyncHook = Box<dyn FnMut(&Path) -> io::Result<()>>;
    thread_local! {
        pub(super) static ON_SYNC: std::cell::RefCell<SyncHook> =
            std::cell::RefCell::new(Box::new(|_| Ok(())));
    }

    fn sync_fixture() -> (tempfile::TempDir, PathBuf, NaiveDate) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pimp.db");
        let day = DateTime::UNIX_EPOCH.date_naive();
        let store = Store::open(&path).unwrap();
        store
            .db
            .execute_batch("INSERT INTO areas VALUES(1,'First')")
            .unwrap();
        store.backup_daily(&path, day).unwrap();
        store
            .db
            .execute_batch("INSERT INTO areas VALUES(2,'Second')")
            .unwrap();
        (dir, path, day)
    }

    #[test]
    fn syncs_directories_in_publication_order() {
        let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let recorded = events.clone();
        ON_SYNC.set(Box::new(move |dir| {
            let data = if dir.ends_with("backups") {
                dir.parent().unwrap()
            } else {
                dir
            };
            let path = data.join("pimp.db");
            assert!(
                folder(&path)
                    .join(daily_name(DateTime::UNIX_EPOCH.date_naive()))
                    .is_file()
            );
            let saved = matching_files(&folder(&path), restore_timestamp)?.len();
            let rows = read_only(&path)
                .unwrap()
                .query_row("SELECT count(*) FROM areas", [], |r| r.get::<_, i64>(0))
                .unwrap();
            recorded.borrow_mut().push((dir.to_owned(), saved, rows));
            Ok(())
        }));
        let (dir, path, day) = sync_fixture();
        restore(&path, day, DateTime::UNIX_EPOCH).unwrap();
        assert_eq!(
            events.take(),
            [
                (folder(&path), 0, 1),
                (folder(&path), 1, 2),
                (dir.path().to_owned(), 1, 1),
            ]
        );
    }

    #[test]
    fn failed_swaps_leave_only_the_original_five_copies() {
        let (dir, path, day) = sync_fixture();
        let backups = folder(&path);
        let saved = || matching_files(&backups, restore_timestamp).unwrap();
        for n in 0..5 {
            fs::write(
                backups.join(format!("before-restore-19690101T00000{n}.000000000Z.db")),
                "Existing",
            )
            .unwrap();
        }
        let original = saved();
        for target in [backups.clone(), dir.path().to_owned()] {
            let mut failed = false;
            ON_SYNC.set(Box::new(move |dir| {
                if !failed && dir == target {
                    failed = true;
                    return Err(io::Error::other("Simulated sync failure"));
                }
                Ok(())
            }));
            assert!(restore(&path, day, DateTime::UNIX_EPOCH).is_err());
            assert_eq!(saved(), original);
            assert_eq!(
                Store::open(&path)
                    .unwrap()
                    .snapshot(DateTime::UNIX_EPOCH, chrono_tz::UTC)
                    .unwrap()
                    .areas
                    .len(),
                2
            );
        }
    }

    #[test]
    fn daily_failures_are_retried_at_ten_minutes_and_cleared_on_success() {
        let mut backups = DailyBackups::default();
        let now = Instant::now();
        backups.run(now, || Err(Error::Invalid("Simulated backup failure.")));
        backups.run(now + RETRY_DELAY - Duration::from_secs(1), || {
            panic!("Retried early")
        });
        assert!(backups.failed_at.is_some());
        backups.run(now + RETRY_DELAY, || Ok(()));
        assert!(backups.failed_at.is_none());
    }
}
