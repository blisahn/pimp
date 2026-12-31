use chrono::DateTime;
use pimp_core::{
    Error, Store,
    model::{Action, FieldValue, Snapshot},
};
use rusqlite::Connection;
use std::{fs, path::Path, sync::Barrier, thread};

fn v1_file(path: &Path, journal: &str) {
    let db = Connection::open(path).unwrap();
    db.pragma_update(None, "journal_mode", journal).unwrap();
    db.execute_batch(include_str!("fixtures/schema_v1.sql"))
        .unwrap();
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
         PRAGMA user_version=1;
         INSERT INTO areas VALUES (1,'Sample'),(2,'Empty');
         INSERT INTO stages VALUES (1,1,'Start',0,0),(2,2,'Start',0,0);
         INSERT INTO projects VALUES
            (1,1,0,'Science',' Fiction College ',' XY ','Notes','Reply'),
            (2,1,1,'Arts',char(9),' ZZ ','',''),
            (3,1,2,'Geology',' Imaginary College ',char(10),'',''),
            (4,1,3,'Design',' ','','', '');
         INSERT INTO tasks VALUES (1,'Sample task','','normal',NULL,NULL);
         INSERT INTO task_links VALUES (1,1,'First'),(1,2,'Second');
         INSERT INTO deadlines VALUES (1,1,'Application','2030-02-01',NULL,NULL,0);
         INSERT INTO links VALUES (1,1,'Sample link','https://example.org');",
    )
    .unwrap();
}

fn version(db: &Connection) -> i64 {
    db.pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap()
}

fn schema(db: &Connection) -> Vec<String> {
    db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|sql| {
            sql.unwrap()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect()
}

fn assert_upgraded_schema(path: &Path, backup: &Connection) {
    let dir = tempfile::tempdir().unwrap();
    let fresh = dir.path().join("fresh.db");
    assert!(Store::open(&fresh).unwrap().memories().unwrap().is_empty());
    let fresh = Connection::open(fresh).unwrap();
    let upgraded = Connection::open(path).unwrap();
    assert_eq!(version(&fresh), 6);
    assert_eq!(version(&upgraded), 6);
    assert_eq!(schema(&upgraded), schema(&fresh));
    assert!(backup.prepare("SELECT * FROM memories").is_err());
    assert!(backup.prepare("SELECT * FROM memory_skips").is_err());

    let prefix = format!("sample.db.v{}.bak", version(backup));
    let backups = || {
        fs::read_dir(path.parent().unwrap())
            .unwrap()
            .filter(|entry| {
                entry
                    .as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(&prefix)
            })
            .count()
    };
    let before = backups();
    assert!(Store::open(path).unwrap().memories().unwrap().is_empty());
    assert_eq!(backups(), before);
}

fn counts(db: &Connection) {
    for (table, count) in [
        ("areas", 2),
        ("stages", 2),
        ("projects", 4),
        ("tasks", 1),
        ("task_links", 2),
        ("deadlines", 1),
        ("links", 1),
    ] {
        let actual: i64 = db
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(actual, count, "{table}");
    }
}

fn snapshot(db: &Store) -> Snapshot {
    let mut snapshot = db.snapshot(DateTime::UNIX_EPOCH, chrono_tz::UTC).unwrap();
    // Migration comparisons span connections, each with its own data version.
    snapshot.data_version = 0;
    snapshot
}

#[test]
fn upgrades_v1_and_keeps_a_versioned_backup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    v1_file(&path, "WAL");
    let existing = dir.path().join("sample.db.v1.bak");
    fs::write(&existing, "Existing backup").unwrap();

    let store = Store::open(&path).unwrap();
    let snap = snapshot(&store);
    let fields = &snap.areas[0].fields;
    assert_eq!(
        fields
            .iter()
            .map(|f| (f.name.as_str(), f.colored))
            .collect::<Vec<_>>(),
        [("Üniversite", false), ("Ülke", true)]
    );
    assert!(snap.areas[1].fields.is_empty());
    let university = fields[0].id;
    let region = fields[1].id;
    let value = |field_id, text: &str| FieldValue {
        field_id,
        value: text.into(),
    };
    let project = |id| snap.projects.iter().find(|p| p.id == id).unwrap();
    assert_eq!(
        project(1).values,
        [value(university, "Fiction College"), value(region, "XY")]
    );
    assert_eq!(project(2).values, [value(region, "ZZ")]);
    assert_eq!(project(3).values, [value(university, "Imaginary College")]);
    assert!(project(4).values.is_empty());
    assert_eq!(project(1).waiting, "Reply");
    assert_eq!(project(1).notes, "Notes");
    assert_eq!(project(1).tasks[0].note, "First");
    assert_eq!(project(2).tasks[0].note, "Second");
    assert_eq!(project(1).deadlines[0].label, "Application");
    assert_eq!(project(1).links[0].url, "https://example.org");
    assert_eq!(snap.tasks[0].project_ids, [1, 2]);
    let updated = Connection::open(&path).unwrap();
    counts(&updated);
    let columns = updated
        .prepare("SELECT * FROM projects")
        .unwrap()
        .column_count();
    assert_eq!(columns, 6);
    assert_eq!(fs::read_to_string(existing).unwrap(), "Existing backup");
    let backup_path = dir.path().join("sample.db.v1.bak.1");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&backup_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let backup = Connection::open(backup_path).unwrap();
    assert_eq!(version(&backup), 1);
    assert_upgraded_schema(&path, &backup);
    counts(&backup);
    assert_eq!(
        backup
            .query_row(
                "SELECT institution,country FROM projects WHERE id=1",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .unwrap(),
        (" Fiction College ".into(), " XY ".into())
    );
    drop(store);
    let mut reopened = Store::open(&path).unwrap();
    assert_eq!(snapshot(&reopened), snap);
    assert!(!dir.path().join("sample.db.v1.bak.2").exists());

    reopened
        .apply(
            Action::DeleteField { id: university },
            DateTime::UNIX_EPOCH,
            None,
        )
        .unwrap();
    let remaining: i64 = updated
        .query_row("SELECT count(*) FROM project_values", [], |r| r.get(0))
        .unwrap();
    assert_eq!(remaining, 2);
    let position: i64 = updated
        .query_row("SELECT position FROM fields WHERE id=?", [region], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(position, 0);
}

#[test]
fn concurrent_open_only_upgrades_once() {
    for journal in ["DELETE", "WAL"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.db");
        v1_file(&path, journal);
        let ready = Barrier::new(2);
        thread::scope(|s| {
            let open = || {
                ready.wait();
                snapshot(&Store::open(&path).unwrap())
            };
            let first = s.spawn(open);
            let second = s.spawn(open);
            assert_eq!(first.join().unwrap(), second.join().unwrap());
        });
        assert!(dir.path().join("sample.db.v1.bak").exists());
        assert!(!dir.path().join("sample.db.v1.bak.1").exists());
    }
}

#[test]
fn failed_backup_leaves_the_original_at_v1() {
    let dir = tempfile::tempdir().unwrap();
    // The existing backup fits within Linux's filename limit, but its numbered alternative does not.
    let name = "x".repeat(247);
    let path = dir.path().join(&name);
    v1_file(&path, "DELETE");
    fs::write(dir.path().join(format!("{name}.v1.bak")), "Existing backup").unwrap();
    let before = fs::read(&path).unwrap();
    assert!(matches!(Store::open(&path), Err(Error::Backup(_))));
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn rejects_a_newer_version_before_writing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    v1_file(&path, "DELETE");
    let db = Connection::open(&path).unwrap();
    db.pragma_update(None, "user_version", 7).unwrap();
    drop(db);
    let before = fs::read(&path).unwrap();
    assert!(matches!(Store::open(&path), Err(Error::NewerVersion)));
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn upgrades_v2_without_losing_rows_or_replacing_a_backup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    v1_file(&path, "WAL");
    let db = Connection::open(&path).unwrap();
    db.execute_batch(include_str!("../src/fields.sql")).unwrap();
    db.execute_batch(
        "ALTER TABLE projects DROP COLUMN institution;
        ALTER TABLE projects DROP COLUMN country;
        INSERT INTO fields VALUES(1,1,'Group',0,1);
        INSERT INTO project_values VALUES(1,1,'Blue');
        PRAGMA user_version=2;",
    )
    .unwrap();
    let existing = dir.path().join("sample.db.v2.bak");
    fs::write(&existing, "Old").unwrap();
    let store = Store::open(&path).unwrap();
    let snap = snapshot(&store);
    assert!(!snap.tasks[0].starred);
    assert_eq!(snap.areas[0].fields[0].name, "Group");
    assert_eq!(
        snap.projects.iter().find(|p| p.id == 1).unwrap().values[0].value,
        "Blue"
    );
    counts(&db);
    assert_eq!(fs::read_to_string(existing).unwrap(), "Old");
    let backup = Connection::open(dir.path().join("sample.db.v2.bak.1")).unwrap();
    counts(&backup);
    assert_eq!(version(&backup), 2);
    assert!(backup.prepare("SELECT starred FROM tasks").is_err());
    assert_upgraded_schema(&path, &backup);
}

#[test]
fn upgrades_v3_and_keeps_every_row() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    v1_file(&path, "WAL");
    drop(Store::open(&path).unwrap());
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "UPDATE tasks SET starred=1; DROP TABLE changes; DROP TABLE memories;
        DROP TABLE memory_skips; PRAGMA application_id=0; PRAGMA user_version=3;",
    )
    .unwrap();
    let before = snapshot_of(&db);
    let store = Store::open(&path).unwrap();
    assert!(snapshot(&store).tasks[0].starred);
    assert!(store.history(10, None).unwrap().is_empty());
    counts(&db);
    assert_eq!(snapshot_of(&db), before);
    let backup = Connection::open(dir.path().join("sample.db.v3.bak")).unwrap();
    assert_eq!(version(&backup), 3);
    assert_eq!(snapshot_of(&backup), before);
    assert_upgraded_schema(&path, &backup);
}

fn snapshot_of(db: &Connection) -> Vec<String> {
    [
        "projects",
        "project_values",
        "tasks",
        "task_links",
        "deadlines",
        "links",
    ]
    .iter()
    .flat_map(|table| {
        let mut stmt = db.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let columns = stmt.column_count();
        stmt.query_map([], |row| {
            Ok((0..columns)
                .map(|i| format!("{:?}", row.get_ref(i).unwrap()))
                .collect::<String>())
        })
        .unwrap()
        .map(Result::unwrap)
        .collect::<Vec<_>>()
    })
    .collect()
}

#[test]
fn upgrades_v4_history_without_losing_entries() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    drop(Store::open(&path).unwrap());
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "DROP INDEX changes_chat_turn;
         ALTER TABLE changes DROP COLUMN chat_turn;
         DROP TABLE memories;
         DROP TABLE memory_skips;
         PRAGMA user_version=4;
         PRAGMA application_id=0;
         INSERT INTO changes(id,at,agent,item,item_id,title,after)
         VALUES (17,'2030-02-03T10:00:00Z','Fixture','project',99,'Example','{}');",
    )
    .unwrap();
    drop(db);

    let store = Store::open(&path).unwrap();
    assert_eq!(
        store.changes(&[17]).unwrap(),
        store.history(1, None).unwrap()
    );
    assert_eq!(store.changes(&[17]).unwrap()[0].id, 17);
    let backup = Connection::open(dir.path().join("sample.db.v4.bak")).unwrap();
    assert_eq!(version(&backup), 4);
    assert_upgraded_schema(&path, &backup);
    assert_ne!(
        pimp_core::agent::AgentStore::open(&path)
            .unwrap()
            .application_id()
            .unwrap(),
        0
    );
}

#[test]
fn upgrades_v5_without_repeating_chat_turn_migration() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    v1_file(&path, "WAL");
    drop(Store::open(&path).unwrap());
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "DROP TABLE memories;
         DROP TABLE memory_skips;
         PRAGMA user_version=5;
         INSERT INTO changes(id,at,agent,item,item_id,title,after,chat_turn)
         VALUES (17,'2030-02-03T10:00:00Z','Fixture','project',1,'Example','{}','test-turn');",
    )
    .unwrap();
    let before = snapshot_of(&db);
    let application_id = || {
        db.pragma_query_value(None, "application_id", |r| r.get::<_, i32>(0))
            .unwrap()
    };
    let id = application_id();

    drop(Store::open(&path).unwrap());
    let backup = Connection::open(dir.path().join("sample.db.v5.bak")).unwrap();
    assert_eq!(version(&backup), 5);
    assert_upgraded_schema(&path, &backup);
    assert_eq!(snapshot_of(&db), before);
    assert_eq!(snapshot_of(&backup), before);
    assert_eq!(application_id(), id);
    for connection in [db, backup] {
        let turn: String = connection
            .query_row("SELECT chat_turn FROM changes WHERE id=17", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(turn, "test-turn");
    }
}
