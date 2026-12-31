use chrono::{DateTime, NaiveDate, TimeDelta, Utc};
use pimp_core::{
    Error, Store,
    agent::{AgentAction, AgentStore},
    backup,
    model::{Action::*, Id, MemoryFields, MemoryKind, NewStage},
};
use rusqlite::Connection;
use serde_json::json;

const NOW: DateTime<Utc> = DateTime::UNIX_EPOCH;

fn projects(store: &mut Store) {
    store
        .apply(
            CreateArea {
                name: "Fictional area".into(),
                stages: vec![NewStage {
                    name: "Start".into(),
                    closed: false,
                }],
            },
            NOW,
            None,
        )
        .unwrap();
    for name in ["Dawn", "Dusk"] {
        store
            .apply(
                SaveProject {
                    id: None,
                    area_id: 1,
                    stage_id: 1,
                    name: name.into(),
                    values: vec![],
                    notes: String::new(),
                    waiting: String::new(),
                },
                NOW,
                None,
            )
            .unwrap();
    }
}

fn note(project_id: Option<Id>, text: impl Into<String>) -> MemoryFields {
    MemoryFields {
        project_id,
        kind: MemoryKind::Note,
        text: text.into(),
        reason: None,
        decided_on: None,
    }
}

fn add(store: &mut Store, fields: MemoryFields) -> Id {
    store
        .apply(SaveMemory { id: None, fields }, NOW, None)
        .unwrap()
        .unwrap()
}

#[test]
fn validates_content_and_updates_only_when_content_or_scope_changes() {
    let mut store = Store::in_memory().unwrap();
    projects(&mut store);
    let date = NaiveDate::from_ymd_opt(2032, 2, 29).unwrap();
    let mut fields = note(None, format!("\u{2003}{} \n", "ş🙂".repeat(125)));
    fields.kind = MemoryKind::Decision;
    fields.reason = Some("İ🪴".repeat(125));
    fields.decided_on = Some(date);
    let id = add(&mut store, fields.clone());
    let entry = store.memories().unwrap().remove(0);
    assert_eq!(entry.fields.text, "ş🙂".repeat(125));
    assert_eq!(entry.fields.reason, fields.reason);
    assert_eq!(entry.fields.decided_on, Some(date));
    assert!(entry.enabled);
    assert_eq!(entry.proposal_id, None);
    assert_eq!(entry.created_at, NOW);
    assert_eq!(entry.updated_at, NOW);

    let later = NOW + TimeDelta::seconds(1);
    let edit = |store: &mut Store, fields| {
        store.apply(
            SaveMemory {
                id: Some(id),
                fields,
            },
            later,
            None,
        )
    };
    edit(&mut store, fields.clone()).unwrap();
    for enabled in [false, false, true] {
        store
            .apply(SetMemoryEnabled { id, enabled }, later, None)
            .unwrap();
        let stored = store.memories().unwrap().remove(0);
        assert_eq!(stored.enabled, enabled);
        assert_eq!(stored.updated_at, NOW);
    }

    fields.reason.as_mut().unwrap().push('ğ');
    assert_eq!(
        edit(&mut store, fields.clone()).unwrap_err().code(),
        "memory_too_long"
    );
    assert_eq!(
        store
            .apply(
                SaveMemory {
                    id: None,
                    fields: fields.clone()
                },
                later,
                None
            )
            .unwrap_err()
            .code(),
        "memory_too_long"
    );
    assert_eq!(store.memories().unwrap(), [entry]);

    for invalid in [
        note(None, "\u{2003}\t"),
        MemoryFields {
            reason: Some("Fixture reason".into()),
            ..note(None, "Note")
        },
        MemoryFields {
            decided_on: Some(date),
            ..note(None, "Note")
        },
        MemoryFields {
            kind: MemoryKind::Decision,
            ..note(None, "Decision")
        },
        MemoryFields {
            kind: MemoryKind::Decision,
            decided_on: NaiveDate::from_ymd_opt(0, 1, 1),
            ..note(None, "Decision")
        },
    ] {
        assert!(matches!(edit(&mut store, invalid), Err(Error::Invalid(_))));
    }
    // Changing the reason, date, kind, or scope counts as an edit even if text stays the same.
    fields.text = fields.text.trim().into();
    fields.reason = None;
    let edits = [
        fields.clone(),
        MemoryFields {
            decided_on: date.succ_opt(),
            ..fields.clone()
        },
        note(None, fields.text.clone()),
        note(Some(1), fields.text),
    ];
    for (i, fields) in edits.into_iter().enumerate() {
        let at = later + TimeDelta::seconds(i as i64);
        store
            .apply(
                SaveMemory {
                    id: Some(id),
                    fields: fields.clone(),
                },
                at,
                None,
            )
            .unwrap();
        let stored = store.memories().unwrap().remove(0);
        assert_eq!(stored.fields, fields);
        assert_eq!(stored.updated_at, at);
        assert_eq!(stored.created_at, NOW);
    }

    for action in [
        SaveMemory {
            id: None,
            fields: note(Some(99), "Missing project"),
        },
        SaveMemory {
            id: Some(id),
            fields: note(Some(99), "Missing project"),
        },
        SaveMemory {
            id: Some(99),
            fields: note(None, "Missing entry"),
        },
        SetMemoryEnabled {
            id: 99,
            enabled: false,
        },
        DeleteMemory { id: 99 },
    ] {
        assert!(matches!(
            store.apply(action, later, None),
            Err(Error::NotFound)
        ));
    }
}

#[test]
fn trims_the_reason_and_drops_a_blank_one() {
    let mut store = Store::in_memory().unwrap();
    for (reason, expected) in [
        ("  Fixture reason\n", Some("Fixture reason")),
        (" \t", None),
    ] {
        let id = add(
            &mut store,
            MemoryFields {
                kind: MemoryKind::Decision,
                reason: Some(reason.into()),
                decided_on: NaiveDate::from_ymd_opt(2030, 1, 1),
                ..note(None, "Decision")
            },
        );
        let entries = store.memories().unwrap();
        let entry = entries.iter().find(|entry| entry.id == id).unwrap();
        assert_eq!(entry.fields.reason.as_deref(), expected);
    }
}

#[test]
fn counts_enabled_unicode_text_and_reasons_in_each_scope() {
    let mut store = Store::in_memory().unwrap();
    projects(&mut store);
    let moving = add(&mut store, note(Some(2), "🙂"));
    let full_entry = MemoryFields {
        kind: MemoryKind::Decision,
        reason: Some("🙂".repeat(250)),
        decided_on: NaiveDate::from_ymd_opt(2030, 1, 1),
        ..note(None, "ğ".repeat(250))
    };
    let mut general_ids = vec![];
    for _ in 0..7 {
        general_ids.push(add(&mut store, full_entry.clone()));
        add(
            &mut store,
            MemoryFields {
                project_id: Some(1),
                ..full_entry.clone()
            },
        );
    }
    add(
        &mut store,
        MemoryFields {
            project_id: Some(1),
            ..full_entry
        },
    );
    let almost = add(&mut store, note(None, format!("{}\0🙂", "İ".repeat(497))));
    let last = add(&mut store, note(None, "🙂"));
    general_ids.extend([almost, last]);
    let before = store.memories().unwrap();
    assert_eq!(
        before[..9].iter().map(|entry| entry.id).collect::<Vec<_>>(),
        general_ids
    );
    assert!(
        before[9..17]
            .iter()
            .all(|entry| entry.fields.project_id == Some(1))
    );
    assert_eq!(before[17].id, moving);

    for action in [
        SaveMemory {
            id: None,
            fields: note(None, "ö"),
        },
        SaveMemory {
            id: None,
            fields: note(Some(1), "🙂"),
        },
        SaveMemory {
            id: Some(almost),
            fields: note(None, "İ".repeat(500)),
        },
        SaveMemory {
            id: Some(moving),
            fields: note(None, "🙂"),
        },
        SaveMemory {
            id: Some(last),
            fields: note(Some(1), "🙂"),
        },
    ] {
        assert_eq!(
            store.apply(action, NOW, None).unwrap_err().code(),
            "memory_list_full"
        );
    }
    assert_eq!(store.memories().unwrap(), before);

    store
        .apply(
            SetMemoryEnabled {
                id: moving,
                enabled: false,
            },
            NOW,
            None,
        )
        .unwrap();
    store
        .apply(
            SaveMemory {
                id: Some(moving),
                fields: note(None, "ö"),
            },
            NOW,
            None,
        )
        .unwrap();
    let enable = SetMemoryEnabled {
        id: moving,
        enabled: true,
    };
    assert_eq!(
        store.apply(enable.clone(), NOW, None).unwrap_err().code(),
        "memory_list_full"
    );
    store
        .apply(
            SetMemoryEnabled {
                id: last,
                enabled: false,
            },
            NOW,
            None,
        )
        .unwrap();
    store.apply(enable, NOW, None).unwrap();
    assert!(
        store
            .memories()
            .unwrap()
            .iter()
            .find(|entry| entry.id == moving)
            .unwrap()
            .enabled
    );
}

#[test]
fn undo_restores_the_entry_even_when_the_list_filled_since_deletion() {
    let mut store = Store::in_memory().unwrap();
    projects(&mut store);
    let text = "ş🙂".repeat(250);
    let id = add(&mut store, note(None, text.clone()));
    for _ in 0..7 {
        add(&mut store, note(None, text.clone()));
    }
    let original = store.memories().unwrap().remove(0);
    let token = store
        .apply(DeleteMemory { id }, NOW, None)
        .unwrap()
        .unwrap();
    let replacement = add(&mut store, note(None, text.clone()));
    store.apply(UndoDelete { token }, NOW, None).unwrap();
    assert_eq!(store.memories().unwrap()[0], original);
    assert!(matches!(
        store.apply(UndoDelete { token }, NOW, None),
        Err(Error::NotFound)
    ));

    store
        .apply(
            SaveMemory {
                id: Some(id),
                fields: note(None, "ğ".repeat(499)),
            },
            NOW,
            None,
        )
        .unwrap();
    store
        .apply(
            SaveMemory {
                id: Some(replacement),
                fields: note(Some(1), text),
            },
            NOW,
            None,
        )
        .unwrap();
    add(&mut store, note(None, "🙂"));
}

fn skips(db: &Connection) -> Vec<(Id, Option<Id>, String, String)> {
    db.prepare("SELECT * FROM memory_skips ORDER BY id")
        .unwrap()
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

#[test]
fn project_undo_and_backup_restore_both_memory_tables() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    let mut store = Store::open(&path).unwrap();
    projects(&mut store);
    let id = add(&mut store, note(Some(1), "Project memory fixture"));
    add(&mut store, note(None, "General memory fixture"));
    store
        .apply(SetMemoryEnabled { id, enabled: false }, NOW, None)
        .unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "UPDATE memories SET proposal_id='fictional-proposal' WHERE project_id=1;
         INSERT INTO memory_skips VALUES
           (8,1,'Project skip fixture','2030-01-01T00:00:00Z'),
           (9,NULL,'General skip fixture','2030-01-02T00:00:00Z');",
    )
    .unwrap();
    let entries = store.memories().unwrap();
    let skipped = skips(&db);
    for invalid in [
        "UPDATE memories SET kind='other'",
        "UPDATE memories SET enabled=2",
        "UPDATE memories SET reason='A note cannot have a reason'",
        "UPDATE memories SET kind='decision' WHERE id=1",
        "UPDATE memories SET proposal_id='fictional-proposal' WHERE project_id IS NULL",
    ] {
        assert_eq!(
            db.execute(invalid, []).unwrap_err().sqlite_error_code(),
            Some(rusqlite::ErrorCode::ConstraintViolation),
            "{invalid}"
        );
    }
    let day = NaiveDate::from_ymd_opt(2030, 1, 1).unwrap();
    store.backup_daily(&path, day).unwrap();

    let drop_project = |store: &mut Store| {
        store
            .apply(DeleteProject { id: 1 }, NOW, None)
            .unwrap()
            .unwrap()
    };
    let token = drop_project(&mut store);
    assert_eq!(store.memories().unwrap(), [entries[0].clone()]);
    assert_eq!(skips(&db), [skipped[1].clone()]);
    store.apply(UndoDelete { token }, NOW, None).unwrap();
    assert_eq!(store.memories().unwrap(), entries);
    assert_eq!(skips(&db), skipped);

    drop_project(&mut store);
    drop(store);
    drop(db);
    let restored = backup::restore(&path, day, NOW).unwrap();
    assert_eq!(restored.memories().unwrap(), entries);
    assert_eq!(skips(&Connection::open(path).unwrap()), skipped);
}

#[test]
fn assistant_snapshot_and_actions_exclude_memory() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    let mut store = Store::open(&path).unwrap();
    projects(&mut store);
    let agent = AgentStore::open(&path).unwrap();
    let read = || {
        let mut snapshot = agent.snapshot(NOW, chrono_tz::UTC).unwrap();
        snapshot.data_version = 0;
        serde_json::to_value(snapshot).unwrap()
    };
    let before = read();
    let save = json!({"type":"save_memory","project_id":1,"kind":"note","text":"Secret fixture"});
    store
        .apply(serde_json::from_value(save.clone()).unwrap(), NOW, None)
        .unwrap();
    assert_eq!(read(), before);
    for action in [
        save,
        json!({"type":"set_memory_enabled","id":1,"enabled":false}),
        json!({"type":"delete_memory","id":1}),
    ] {
        assert!(serde_json::from_value::<AgentAction>(action).is_err());
    }
    assert!(before.get("memories").is_none());
}

#[test]
fn undoing_assistant_project_creation_preserves_later_memory() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    let mut store = Store::open(&path).unwrap();
    projects(&mut store);
    let project = AgentStore::open(&path)
        .unwrap()
        .apply(
            "Fixture",
            serde_json::from_value(json!({"type":"save_project","stage_id":1,"name":"Noon"}))
                .unwrap(),
            NOW,
        )
        .unwrap();
    let change = store.history(1, None).unwrap()[0].id;
    let id = add(&mut store, note(Some(project), "Later memory fixture"));
    let undo = || UndoChange { id: change };
    assert!(matches!(
        store.apply(undo(), NOW, None),
        Err(Error::ChangedSince)
    ));
    store.apply(DeleteMemory { id }, NOW, None).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute(
        "INSERT INTO memory_skips(project_id,text,skipped_at) VALUES (?,'Skip fixture','2030-01-01T00:00:00Z')",
        [project],
    ).unwrap();
    assert!(matches!(
        store.apply(undo(), NOW, None),
        Err(Error::ChangedSince)
    ));
    assert_eq!(skips(&db).len(), 1);
}

#[test]
fn a_memory_read_failure_is_a_chat_storage_error() {
    use pimp_core::chat::{ChatStore, ProjectLookup};

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("fixture.db");
    Store::open(&path).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute("DROP TABLE memories", []).unwrap();

    let chat = ChatStore::open(&path).unwrap();
    assert!(chat.resolve_project(ProjectLookup::General).is_ok());
    assert!(matches!(
        chat.read_turn(ProjectLookup::General),
        Err(Error::Storage(_))
    ));
}
