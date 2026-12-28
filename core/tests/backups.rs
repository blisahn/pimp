use chrono::{DateTime, NaiveDate, TimeDelta, Utc};
use pimp_core::{
    Store,
    backup::{self, DailyBackups},
    model::{Action, NewStage},
};
use rusqlite::Connection;
use std::{fs, path::Path};

const NOW: DateTime<Utc> = DateTime::UNIX_EPOCH;

fn day(n: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2030, 1, n).unwrap()
}

fn add_area(store: &mut Store, name: &str) {
    store
        .apply(
            Action::CreateArea {
                name: name.into(),
                stages: vec![NewStage {
                    name: "Start".into(),
                    closed: false,
                }],
            },
            NOW,
            None,
        )
        .unwrap();
}

fn areas(store: &Store) -> Vec<String> {
    store
        .snapshot(NOW, chrono_tz::UTC)
        .unwrap()
        .areas
        .into_iter()
        .map(|area| area.name)
        .collect()
}

fn fixture() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path().join("pimp.db")).unwrap();
    add_area(&mut store, "Sample area");
    (dir, store)
}

fn daily(path: &Path, day: u32) -> std::path::PathBuf {
    path.join(format!("backups/pimp-{}.db", self::day(day)))
}

fn saved(path: &Path) -> Vec<std::path::PathBuf> {
    fs::read_dir(path.join("backups"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("before-restore-")
                && path.extension().is_some_and(|ext| ext == "db")
        })
        .collect()
}

#[test]
fn makes_one_copy_per_day_and_skips_an_empty_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pimp.db");
    let mut store = Store::open(&path).unwrap();
    store.backup_daily(&path, day(1)).unwrap();
    assert!(!dir.path().join("backups").exists());

    add_area(&mut store, "Sample area");
    store.backup_daily(&path, day(1)).unwrap();
    let first = fs::read(daily(dir.path(), 1)).unwrap();
    add_area(&mut store, "Second area");
    store.backup_daily(&path, day(1)).unwrap();
    assert_eq!(fs::read(daily(dir.path(), 1)).unwrap(), first);
    store.backup_daily(&path, day(2)).unwrap();
    let status = DailyBackups::default().status(&path).unwrap();
    assert!(!status.last_failure);
    assert_eq!(
        status
            .backups
            .iter()
            .map(|entry| entry.day)
            .collect::<Vec<_>>(),
        [day(2), day(1)],
    );
    assert_eq!(status.backups[1].size, first.len() as u64);
    assert_eq!(areas(&Store::open(daily(dir.path(), 2)).unwrap()).len(), 2);
}

#[test]
fn prunes_only_matching_daily_files() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    let folder = dir.path().join("backups");
    let other = [
        "pimp-2030-01-01.db.tmp",
        "pimp-2030-1-01.db",
        "pimp-2030-02-30.db",
        "before-restore-19700101T000000.000000000Z.db",
    ];
    for name in other {
        fs::write(folder.join(name), "Fixture").unwrap();
    }
    let subfolder = folder.join("pimp-2020-01-01.db");
    fs::create_dir(&subfolder).unwrap();
    for date in 2..=16 {
        store.backup_daily(&path, day(date)).unwrap();
    }
    let status = DailyBackups::default().status(&path).unwrap();
    assert_eq!(
        status
            .backups
            .iter()
            .map(|entry| entry.day)
            .collect::<Vec<_>>(),
        (3..=16).rev().map(day).collect::<Vec<_>>(),
    );
    for name in other {
        assert_eq!(fs::read_to_string(folder.join(name)).unwrap(), "Fixture");
    }
    assert!(subfolder.is_dir());
}

#[test]
fn a_failed_write_leaves_the_store_readable_and_reports_failure() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    let folder = dir.path().join("backups");
    fs::write(&folder, "Blocked backup folder").unwrap();
    let mut backups = DailyBackups::default();
    let mut snapshot = store.snapshot(NOW, chrono_tz::UTC).unwrap();
    snapshot.local_date = day(1);
    backups.after_snapshot(&store, &path, &snapshot);
    assert_eq!(areas(&store), ["Sample area"]);
    let status = backups.status(&path).unwrap();
    assert!(status.last_failure);
    assert!(status.backups.is_empty());
    assert_eq!(
        fs::read_to_string(&folder).unwrap(),
        "Blocked backup folder"
    );

    fs::remove_file(folder).unwrap();
    backups.after_snapshot(&store, &path, &snapshot);
    assert!(!daily(dir.path(), 1).exists());
}

#[test]
fn restores_an_earlier_day_and_saves_the_current_state() {
    let (dir, mut store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    add_area(&mut store, "Second area");
    drop(store);
    let restored = backup::restore(&path, day(1), NOW).unwrap();
    assert_eq!(areas(&restored), ["Sample area"]);
    let backups = saved(dir.path());
    assert_eq!(backups.len(), 1);
    assert_eq!(areas(&Store::open(&backups[0]).unwrap()).len(), 2);
    drop(restored);
    for seconds in 1..=6 {
        backup::restore(&path, day(1), NOW + TimeDelta::seconds(seconds)).unwrap();
    }
    assert_eq!(saved(dir.path()).len(), 5);
    assert!(!backups[0].exists());
}

#[test]
fn upgrades_a_v1_backup_when_restored() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    drop(store);
    let old = daily(dir.path(), 1);
    fs::create_dir(old.parent().unwrap()).unwrap();
    let db = Connection::open(&old).unwrap();
    db.execute_batch(include_str!("fixtures/schema_v1.sql"))
        .unwrap();
    db.execute_batch("PRAGMA user_version=1; INSERT INTO areas VALUES (1,'Legacy area');")
        .unwrap();
    drop(db);

    let restored = backup::restore(&path, day(1), NOW).unwrap();
    assert_eq!(areas(&restored), ["Legacy area"]);
    let version = |path| {
        Connection::open(path)
            .unwrap()
            .pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
            .unwrap()
    };
    assert_eq!(version(path), 5);
    assert_eq!(version(old), 1);
}

#[test]
fn rejects_damaged_unversioned_and_newer_backups_without_modifying_the_database() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    drop(store);
    let selected = daily(dir.path(), 1);
    let before = fs::read(&path).unwrap();
    let original = fs::read(&selected).unwrap();
    for bad in [
        b"Broken database".as_slice(),
        &original[..original.len() / 2],
    ] {
        fs::write(&selected, bad).unwrap();
        assert_eq!(
            backup::restore(&path, day(1), NOW).err().unwrap().code(),
            "backup"
        );
        assert_eq!(fs::read(&path).unwrap(), before);
    }
    for invalid_version in [0, 6] {
        fs::write(&selected, &original).unwrap();
        Connection::open(&selected)
            .unwrap()
            .pragma_update(None, "user_version", invalid_version)
            .unwrap();
        assert!(backup::restore(&path, day(1), NOW).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
    }
    assert!(saved(dir.path()).is_empty());
    assert_eq!(areas(&Store::open(&path).unwrap()), ["Sample area"]);
}

#[test]
fn saves_a_damaged_current_database_and_its_sidecars_as_raw_files() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    drop(store);
    let files = [
        ("", "Broken database"),
        ("-wal", "Original WAL"),
        ("-shm", "Original SHM"),
    ];
    for (suffix, bytes) in files {
        fs::write(dir.path().join(format!("pimp.db{suffix}")), bytes).unwrap();
    }
    assert_eq!(
        DailyBackups::default().status(&path).unwrap().backups.len(),
        1
    );
    let restored = backup::restore(&path, day(1), NOW).unwrap();
    assert_eq!(areas(&restored), ["Sample area"]);
    let backups = saved(dir.path());
    assert_eq!(backups.len(), 1);
    for (suffix, bytes) in files {
        let backup = format!("{}{suffix}", backups[0].display());
        assert_eq!(fs::read_to_string(backup).unwrap(), bytes);
    }
}

#[test]
fn stale_wal_is_never_applied_to_the_restored_copy() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    let wal = dir.path().join("pimp.db-wal");
    let shm = dir.path().join("pimp.db-shm");
    store.backup_daily(&path, day(1)).unwrap();
    drop(store);
    let base = fs::read(&path).unwrap();
    let mut store = Store::open(&path).unwrap();
    add_area(&mut store, "Only in the old WAL");
    let stale_wal = fs::read(&wal).unwrap();
    let stale_shm = fs::read(&shm).unwrap();
    drop(store);
    // Start with a copy whose main file does not yet contain the WAL's rows.
    fs::write(&path, base).unwrap();
    fs::write(&wal, stale_wal).unwrap();
    fs::write(shm, stale_shm).unwrap();
    // Inspect the inode that was live just before the atomic replacement.
    let old = dir.path().join("old.db");
    fs::hard_link(&path, &old).unwrap();
    let restored = backup::restore(&path, day(1), NOW).unwrap();
    assert_eq!(areas(&restored), ["Sample area"]);
    assert_eq!(fs::metadata(wal).unwrap().len(), 0);
    let old = Connection::open(old).unwrap();
    assert_eq!(
        old.pragma_query_value(None, "journal_mode", |r| r.get::<_, String>(0))
            .unwrap(),
        "delete"
    );
    assert_eq!(
        old.query_row("SELECT count(*) FROM areas", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
    let saved = saved(dir.path());
    assert!(areas(&Store::open(&saved[0]).unwrap()).contains(&"Only in the old WAL".to_string()));
}

#[test]
fn an_undo_token_from_before_restore_cannot_undo_a_later_deletion() {
    let (dir, mut store) = fixture();
    let path = dir.path().join("pimp.db");
    let db = Connection::open(&path).unwrap();
    db.execute(
        "INSERT INTO projects VALUES (1,1,0,'Sample project','','')",
        [],
    )
    .unwrap();
    drop(db);
    store.backup_daily(&path, day(1)).unwrap();
    let delete = || Action::DeleteProject { id: 1 };
    let old_token = store.apply(delete(), NOW, None).unwrap().unwrap();
    drop(store);
    let mut restored = backup::restore(&path, day(1), NOW).unwrap();
    assert!(
        restored
            .apply(Action::UndoDelete { token: old_token }, NOW, None)
            .is_err()
    );
    let new_token = restored.apply(delete(), NOW, None).unwrap().unwrap();
    assert!(
        restored
            .apply(Action::UndoDelete { token: old_token }, NOW, None)
            .is_err()
    );
    restored
        .apply(Action::UndoDelete { token: new_token }, NOW, None)
        .unwrap();
}

#[test]
fn clock_rollback_keeps_the_new_daily_copy() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    for n in (1..=15).rev() {
        store.backup_daily(&path, day(n)).unwrap();
    }
    assert!(daily(dir.path(), 1).exists());
    assert!(!daily(dir.path(), 2).exists());
    assert_eq!(
        DailyBackups::default().status(&path).unwrap().backups.len(),
        14
    );
}

#[test]
fn clock_rollback_keeps_the_new_before_restore_copy() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    drop(store);
    for seconds in (0..=5).rev() {
        backup::restore(&path, day(1), NOW + TimeDelta::seconds(seconds)).unwrap();
    }
    assert!(
        dir.path()
            .join("backups/before-restore-19700101T000000.000000000Z.db")
            .exists()
    );
    assert_eq!(saved(dir.path()).len(), 5);
}

#[test]
fn rejects_foreign_key_violations() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    drop(store);
    // The snapshot's inner join would silently omit this project.
    Connection::open(daily(dir.path(), 1))
        .unwrap()
        .execute_batch(
            "PRAGMA foreign_keys=OFF; INSERT INTO projects VALUES(1,99,0,'Example','','');",
        )
        .unwrap();
    assert!(backup::restore(&path, day(1), NOW).is_err());
    assert!(saved(dir.path()).is_empty());
}

#[test]
fn restores_rows_from_the_daily_wal() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    drop(store);
    let mut source = Store::open(daily(dir.path(), 1)).unwrap();
    add_area(&mut source, "Only in the daily WAL");
    let restored = backup::restore(&path, day(1), NOW).unwrap();
    assert_eq!(areas(&restored), areas(&source));
}

#[cfg(unix)]
#[test]
fn existing_daily_retries_failed_pruning() {
    use std::os::unix::fs::PermissionsExt;
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(15)).unwrap();
    for n in 1..15 {
        fs::write(daily(dir.path(), n), "Old").unwrap();
    }
    let folder = dir.path().join("backups");
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o555)).unwrap();
    let mut backups = DailyBackups::default();
    let mut snapshot = store.snapshot(NOW, chrono_tz::UTC).unwrap();
    snapshot.local_date = day(15);
    backups.after_snapshot(&store, &path, &snapshot);
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
    // Privileged users can prune even in a read-only directory.
    assert!(backups.status(&path).unwrap().last_failure || !daily(dir.path(), 1).exists());
    store.backup_daily(&path, day(15)).unwrap();
    assert!(!daily(dir.path(), 1).exists());
    assert!(daily(dir.path(), 15).exists());
}

#[test]
fn validation_failure_preserves_open_store_and_undo() {
    let (dir, mut store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    fs::write(daily(dir.path(), 1), "Damaged").unwrap();
    Connection::open(&path)
        .unwrap()
        .execute("INSERT INTO projects VALUES (1,1,0,'Example','','')", [])
        .unwrap();
    let token = store
        .apply(Action::DeleteProject { id: 1 }, NOW, None)
        .unwrap()
        .unwrap();
    let mut current = Some(store);
    assert!(backup::restore_store(&mut current, &path, day(1), NOW).is_err());
    current
        .unwrap()
        .apply(Action::UndoDelete { token }, NOW, None)
        .unwrap();
}

#[test]
fn each_restore_changes_the_identity_and_daily_copies_keep_it() {
    let (dir, mut store) = fixture();
    let path = dir.path().join("pimp.db");
    let id = |path: &Path| {
        Connection::open(path)
            .unwrap()
            .pragma_query_value(None, "application_id", |r| r.get::<_, i32>(0))
            .unwrap()
    };
    let original = id(&path);
    assert_ne!(original, 0);
    store.backup_daily(&path, day(1)).unwrap();
    let mut open = Some(store);
    backup::restore_store(&mut open, &path, day(1), NOW).unwrap();
    let first = id(&path);
    assert_ne!(first, 0);
    assert_ne!(first, original);
    assert_eq!(id(&daily(dir.path(), 1)), original);
    store = open.take().unwrap();
    store.backup_daily(&path, day(2)).unwrap();
    assert_eq!(id(&daily(dir.path(), 2)), first);
    drop(store);
    backup::restore(&path, day(2), NOW).unwrap();
    assert_ne!(id(&path), 0);
    assert_ne!(id(&path), first);
    assert_eq!(id(&daily(dir.path(), 2)), first);
}

#[test]
fn restore_without_an_app_store_also_respects_the_assistant_lock() {
    let (dir, store) = fixture();
    let path = dir.path().join("pimp.db");
    store.backup_daily(&path, day(1)).unwrap();
    drop(store);
    let assistant = pimp_core::agent::AgentStore::open(&path).unwrap();
    assert!(matches!(
        backup::restore(&path, day(1), NOW),
        Err(pimp_core::Error::Busy)
    ));
    drop(assistant);
    assert!(backup::restore(&path, day(1), NOW).is_ok());
}
