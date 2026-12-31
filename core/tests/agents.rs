use chrono::{DateTime, NaiveDate, Utc};
use chrono_tz::UTC;
use pimp_core::{
    Error, Store,
    agent::{AgentAction, AgentStore},
    backup,
    history::Change,
    model::{Action::*, *},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{path::PathBuf, thread};

fn now() -> DateTime<Utc> {
    "2030-02-03T10:00:00Z".parse().unwrap()
}

struct Fixture {
    dir: tempfile::TempDir,
    app: Store,
}

/// One area with stages 1 and 2 and fields 1 and 2; projects 1 and 2; task 1 in both;
/// deadline 1 and link 1 in project 1.
fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let app = Store::open(dir.path().join("pimp.db")).unwrap();
    let mut f = Fixture { dir, app };
    let stage = |name: &str| NewStage {
        name: name.into(),
        closed: false,
    };
    f.user(CreateArea {
        name: "Sample".into(),
        stages: vec![stage("First"), stage("Second")],
    });
    for name in ["Place", "Group"] {
        f.user(SaveField {
            id: None,
            area_id: 1,
            name: name.into(),
            colored: false,
        });
    }
    for name in ["Alpha", "Beta"] {
        f.user(project(None, name));
    }
    f.user(SaveTask {
        id: None,
        title: "Letter".into(),
        notes: "Ask early".into(),
        priority: Priority::High,
        due: NaiveDate::from_ymd_opt(2030, 3, 1),
        projects: vec![link(1, "Two pages"), link(2, "One page")],
    });
    f.user(SaveDeadline {
        id: None,
        project_id: 1,
        label: "Apply".into(),
        date: NaiveDate::from_ymd_opt(2030, 4, 1).unwrap(),
        time: "17:00:00".parse().ok(),
        zone: Some(chrono_tz::Europe::Rome),
        verified: true,
    });
    f.user(SaveLink {
        id: None,
        project_id: 1,
        title: "Page".into(),
        url: "https://example.org".into(),
    });
    f
}

fn link(project_id: Id, note: &str) -> TaskLink {
    TaskLink {
        project_id,
        note: note.into(),
    }
}

fn project(id: Option<Id>, name: &str) -> Action {
    SaveProject {
        id,
        area_id: 1,
        stage_id: 1,
        name: name.into(),
        values: vec![
            FieldValue {
                field_id: 1,
                value: "North".into(),
            },
            FieldValue {
                field_id: 2,
                value: "Blue".into(),
            },
        ],
        notes: "Notes".into(),
        waiting: "Reply".into(),
    }
}

impl Fixture {
    fn path(&self) -> PathBuf {
        self.dir.path().join("pimp.db")
    }
    fn user(&mut self, action: Action) -> Option<Id> {
        self.app.apply(action, now(), None).unwrap()
    }
    fn try_agent(&self, action: Value) -> Result<Id, Error> {
        let action: AgentAction = serde_json::from_value(action)?;
        AgentStore::open(self.path())?.apply("Codex", action, now())
    }
    fn agent(&self, action: Value) -> Id {
        self.try_agent(action).unwrap()
    }
    fn undo(&mut self, id: Id) -> Result<Option<Id>, Error> {
        self.app.apply(UndoChange { id }, now(), None)
    }
    fn refuse_undo(&mut self, id: Id) {
        let before = self.data();
        assert!(!self.change(id).can_undo);
        assert_eq!(self.undo(id).unwrap_err().code(), "changed_since");
        assert_eq!(self.data(), before);
    }
    fn accept_undo(&mut self, id: Id) {
        assert!(self.change(id).can_undo);
        assert_eq!(self.undo(id).unwrap(), None);
        assert!(self.change(id).undone);
    }
    fn history(&self) -> Vec<Change> {
        self.app.history(100, None).unwrap()
    }
    fn change(&self, id: Id) -> Change {
        self.history().into_iter().find(|c| c.id == id).unwrap()
    }
    /// Every stored row except the history.
    fn data(&self) -> Vec<String> {
        rows(&self.path())
    }
    fn positions(&self) -> Vec<(Id, i64, Id)> {
        let db = Connection::open(self.path()).unwrap();
        let mut stmt = db
            .prepare("SELECT stage_id,position,id FROM projects ORDER BY 1,2,3")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }
}

fn rows(path: &std::path::Path) -> Vec<String> {
    let db = Connection::open(path).unwrap();
    let mut all = Vec::new();
    for table in [
        "areas",
        "stages",
        "fields",
        "projects",
        "project_values",
        "tasks",
        "task_links",
        "deadlines",
        "links",
    ] {
        let mut stmt = db.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let columns = stmt.column_count();
        let mut rows = stmt.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            let values: Vec<_> = (0..columns).map(|i| row.get_ref(i).unwrap()).collect();
            all.push(format!("{table} {values:?}"));
        }
    }
    all.sort();
    all
}

#[test]
fn a_patch_changes_one_value_and_undo_restores_every_row() {
    let mut f = fixture();
    let original = f.data();
    for (action, field, rows_changed) in [
        (
            json!({"type":"save_project","id":1,"notes":"New"}),
            "notes",
            1,
        ),
        (
            json!({"type":"save_project","id":1,"waiting":""}),
            "waiting",
            1,
        ),
        (
            json!({"type":"save_project","id":1,"values":[{"field_id":2,"value":"Red"}]}),
            "value",
            1,
        ),
        (
            json!({"type":"save_task","id":1,"title":"Essay","due":null,"notes":null}),
            "title",
            1,
        ),
        (
            json!({"type":"save_task","id":1,"clear_due":true}),
            "due",
            1,
        ),
        (json!({"type":"save_task","id":1,"done":true}), "done", 1),
        (
            json!({"type":"save_task","id":1,"starred":true}),
            "starred",
            1,
        ),
        (
            json!({"type":"save_task","id":1,"projects":[{"project_id":2,"note":"Three"}]}),
            "project",
            1,
        ),
        (
            json!({"type":"save_deadline","id":1,"label":"Submit"}),
            "label",
            1,
        ),
        (
            json!({"type":"save_link","id":1,"url":"https://example.com"}),
            "url",
            1,
        ),
    ] {
        assert!(f.agent(action.clone()) > 0);
        let changed = f.data();
        let different = changed.iter().filter(|r| !original.contains(r)).count();
        assert_eq!(different, rows_changed, "{action}");
        assert_eq!(changed.len(), original.len(), "{action}");
        let change = f.history().remove(0);
        assert_eq!(change.fields.len(), 1, "{action}");
        assert_eq!(change.fields[0].field, field);
        assert!(!change.created);
        assert_eq!(change.agent, "Codex");
        f.accept_undo(change.id);
        assert_eq!(f.data(), original, "{action}");
        f.refuse_undo(change.id);
    }
}

#[test]
fn clearing_a_field_value_can_be_undone() {
    let mut f = fixture();
    let original = f.data();
    f.agent(json!({"type":"save_project","id":1,"values":[{"field_id":1,"value":" "}]}));
    assert_eq!(f.data().len(), original.len() - 1);
    let fields = &f.change(1).fields;
    assert_eq!(fields[0].name.as_deref(), Some("Place"));
    assert_eq!(
        (&fields[0].old, &fields[0].new),
        (&json!("North"), &Value::Null)
    );
    f.accept_undo(1);
    assert_eq!(f.data(), original);
}

#[test]
fn linking_a_task_again_keeps_its_note() {
    let f = fixture();
    let original = f.data();
    f.agent(json!({"type":"save_task","id":1,"projects":[{"project_id":1}]}));
    assert_eq!(f.data(), original);
}

#[test]
fn a_change_without_effect_leaves_no_entry() {
    let f = fixture();
    f.agent(json!({"type":"save_project","id":1,"name":" Alpha ","values":null}));
    f.agent(json!({"type":"save_task","id":1,"done":false,"projects":null}));
    f.agent(json!({"type":"save_deadline","id":1,"date":"2030-04-01"}));
    assert!(f.history().is_empty());
}

#[test]
fn a_moved_deadline_is_unverified_unless_told_otherwise() {
    let mut f = fixture();
    f.agent(json!({"type":"save_deadline","id":1,"date":"2030-05-01"}));
    let read = |f: &Fixture| {
        let snapshot = f.app.snapshot(now(), UTC).unwrap();
        let project = snapshot.projects.into_iter().find(|p| p.id == 1).unwrap();
        project.deadlines[0].clone()
    };
    assert!(!read(&f).verified);
    f.accept_undo(1);
    assert!(read(&f).verified);
    f.agent(json!({"type":"save_deadline","id":1,"clear_time":true,"verified":true}));
    let deadline = read(&f);
    assert!(deadline.verified && deadline.time.is_none() && deadline.zone.is_none());
}

#[test]
fn creates_items_and_undo_removes_them() {
    let mut f = fixture();
    let original = f.data();
    let project = f.agent(json!({"type":"save_project","stage_id":1,"name":"Gamma"}));
    let task =
        f.agent(json!({"type":"save_task","title":"Form","projects":[{"project_id":project}]}));
    f.agent(json!({"type":"save_deadline","project_id":project,"label":"End","date":"2030-06-01"}));
    f.agent(
        json!({"type":"save_link","project_id":project,"title":"Site","url":"https://example.org"}),
    );
    let history = f.history();
    assert!(history.iter().all(|c| c.created && c.agent == "Codex"));
    assert_eq!(history[0].projects, ["Gamma"]);
    assert_eq!(f.change(2).item_id, task);
    assert!(f.change(3).fields.iter().all(|f| f.field != "project_id"));
    // The project now has other things in it.
    f.refuse_undo(1);
    for id in [4, 3, 2, 1] {
        f.accept_undo(id);
    }
    assert_eq!(f.data(), original);
    assert_eq!(f.change(1).title, "Gamma");
}

#[test]
fn refuses_what_an_assistant_may_not_do() {
    let f = fixture();
    let before = f.data();
    for action in [
        json!({"type":"delete_project","id":1}),
        json!({"type":"save_area","id":1,"name":"X"}),
        json!({"type":"save_project","id":1,"area_id":2}),
        json!({"type":"save_project","name":"No stage"}),
        json!({"type":"save_project","id":1,"stage_id":99}),
        json!({"type":"save_project","id":1,"name":" "}),
        json!({"type":"save_project","id":1,"values":[{"field_id":99,"value":""}]}),
        json!({"type":"save_project","id":99,"name":"Missing"}),
        json!({"type":"save_task","title":"No project"}),
        json!({"type":"save_task","id":1,"projects":[{"project_id":99}]}),
        json!({"type":"save_deadline","project_id":1,"label":"No date"}),
        json!({"type":"save_deadline","id":1,"project_id":2}),
        json!({"type":"save_link","id":1,"project_id":2}),
        json!({"type":"save_link","id":1,"url":"javascript:alert(1)"}),
    ] {
        assert!(f.try_agent(action.clone()).is_err(), "{action}");
    }
    assert_eq!(f.data(), before);
    assert!(f.history().is_empty());
}

#[test]
fn refuses_to_undo_over_a_later_change() {
    let mut f = fixture();
    f.agent(json!({"type":"save_project","id":1,"notes":"One"}));
    f.agent(json!({"type":"save_project","id":1,"notes":"Two"}));
    f.refuse_undo(1);
    f.accept_undo(2);
    f.accept_undo(1);

    // The user changes another value, then the same one.
    f.agent(json!({"type":"save_task","id":1,"title":"Essay"}));
    f.user(SetTaskDone { id: 1, done: true });
    f.accept_undo(3);
    f.agent(json!({"type":"save_task","id":1,"done":false}));
    f.user(SetTaskDone { id: 1, done: true });
    f.refuse_undo(4);
    f.user(DeleteTask { id: 1 });
    f.refuse_undo(3);
    assert_eq!(f.change(3).title, "Essay");
    assert_eq!(f.undo(99).unwrap_err().code(), "not_found");
}

#[test]
fn refuses_to_undo_what_can_no_longer_be_restored() {
    let mut f = fixture();
    f.agent(json!({"type":"save_project","id":1,"stage_id":2}));
    f.agent(json!({"type":"save_project","id":2,"stage_id":2}));
    f.agent(json!({"type":"save_project","id":1,"values":[{"field_id":1,"value":""}]}));
    f.user(DeleteStage { id: 1 });
    f.user(DeleteField { id: 1 });
    for id in [1, 2, 3] {
        f.refuse_undo(id);
    }

    let mut f = fixture();
    let task = f.agent(json!({"type":"save_task","title":"Form","projects":[{"project_id":1}]}));
    f.agent(json!({"type":"save_task","id":task,"projects":[{"project_id":2}]}));
    f.user(DeleteProject { id: 1 });
    f.refuse_undo(2);
}

#[test]
fn moving_between_stages_keeps_positions_without_gaps() {
    let mut f = fixture();
    f.user(project(None, "Gamma"));
    f.agent(json!({"type":"save_project","id":1,"stage_id":2}));
    assert_eq!(f.positions(), [(1, 0, 2), (1, 1, 3), (2, 0, 1)]);
    let change = f.change(1);
    assert_eq!(change.fields[0].old, json!("First"));
    assert_eq!(change.fields[0].new, json!("Second"));
    f.user(MoveProject {
        id: 3,
        stage_id: 1,
        index: 0,
    });
    f.accept_undo(1);
    assert_eq!(f.positions(), [(1, 0, 3), (1, 1, 2), (1, 2, 1)]);
}

#[test]
fn a_deletion_can_still_be_undone_after_an_assistant_wrote() {
    let mut f = fixture();
    let token = f.user(DeleteProject { id: 1 }).unwrap();
    let new = f.agent(json!({"type":"save_project","stage_id":1,"name":"Gamma"}));
    f.user(UndoDelete { token });
    assert_eq!(f.positions(), [(1, 0, 1), (1, 1, 2), (1, 2, new)]);
}

#[test]
fn pages_through_the_history() {
    let f = fixture();
    for i in 0..5 {
        f.agent(json!({"type":"save_project","id":1,"notes":format!("Note {i}")}));
    }
    let ids = |limit, before| -> Vec<Id> {
        let page = f.app.history(limit, before).unwrap();
        page.iter().map(|c| c.id).collect()
    };
    assert_eq!(ids(2, None), [5, 4]);
    assert_eq!(ids(10, Some(4)), [3, 2, 1]);
}

#[test]
fn an_assistant_never_creates_or_upgrades_a_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pimp.db");
    assert!(matches!(AgentStore::open(&path), Err(Error::NoDatabase)));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    drop(Store::open(&path).unwrap());
    let db = Connection::open(&path).unwrap();
    for (version, older) in [(5, true), (7, false)] {
        db.pragma_update(None, "user_version", version).unwrap();
        match AgentStore::open(&path).err().unwrap() {
            Error::OlderVersion => assert!(older),
            Error::NewerVersion => assert!(!older),
            error => panic!("{error}"),
        }
    }
}

#[test]
fn restoring_waits_for_an_assistant_and_keeps_the_app_working() {
    let f = fixture();
    let day = NaiveDate::from_ymd_opt(2030, 2, 3).unwrap();
    f.app.backup_daily(&f.path(), day).unwrap();
    f.agent(json!({"type":"save_project","id":1,"name":"Changed"}));
    let path = f.path();
    let before = rows(&path);
    let assistant = AgentStore::open(&path).unwrap();
    let mut app = Some(f.app);
    let error = backup::restore_store(&mut app, &path, day, now()).unwrap_err();
    assert_eq!(error.code(), "busy");
    assert_eq!(rows(&path), before);
    app.as_mut()
        .unwrap()
        .apply(
            SetTaskStarred {
                id: 1,
                starred: true,
            },
            now(),
            None,
        )
        .unwrap();
    drop(assistant);
    backup::restore_store(&mut app, &path, day, now()).unwrap();
    let store = app.unwrap();
    assert!(store.history(10, None).unwrap().is_empty());
    let snapshot = store.snapshot(now(), UTC).unwrap();
    assert!(snapshot.projects.iter().all(|p| p.name != "Changed"));
}

#[test]
fn the_app_and_an_assistant_write_at_the_same_time() {
    let mut f = fixture();
    let path = f.path();
    let assistant = thread::spawn(move || {
        for i in 0..50 {
            let action = json!({"type":"save_project","stage_id":1,"name":format!("New {i}")});
            AgentStore::open(&path)
                .unwrap()
                .apply("Codex", serde_json::from_value(action).unwrap(), now())
                .unwrap();
        }
    });
    for i in 0..50 {
        f.user(project(None, &format!("Mine {i}")));
    }
    assistant.join().unwrap();
    assert_eq!(f.history().len(), 50);
    let positions: Vec<_> = f.positions().iter().map(|p| p.1).collect();
    assert_eq!(positions, (0..102).collect::<Vec<_>>());
}

#[test]
fn data_version_changes_only_when_another_connection_writes() {
    let mut f = fixture();
    let initial = f.app.data_version().unwrap();
    f.user(SetTaskStarred {
        id: 1,
        starred: true,
    });
    assert_eq!(f.app.data_version().unwrap(), initial);

    f.agent(json!({"type":"save_project","id":1,"notes":"Updated"}));
    let after_agent = f.app.data_version().unwrap();
    assert_ne!(after_agent, initial);

    f.user(SetTaskStarred {
        id: 1,
        starred: false,
    });
    assert_eq!(f.app.data_version().unwrap(), after_agent);
}

#[test]
fn a_snapshot_version_guards_app_writes_against_external_changes() {
    let mut f = fixture();
    let version = f.app.snapshot(now(), UTC).unwrap().data_version;
    f.app.backup_daily(&f.path(), now().date_naive()).unwrap();
    let edit = SetTaskStarred {
        id: 1,
        starred: true,
    };
    f.app.apply(edit.clone(), now(), Some(version)).unwrap();
    assert_eq!(f.app.snapshot(now(), UTC).unwrap().data_version, version);
    f.agent(json!({"type":"save_task","id":1,"title":"New title","projects":[{"project_id":2,"note":"Keep me"}]}));
    let before = f.data();
    let err = f
        .app
        .apply(DeleteTask { id: 1 }, now(), Some(version))
        .unwrap_err();
    assert_eq!(err.code(), "stale");
    assert_eq!(f.data(), before);
    assert_eq!(f.history().len(), 1);
    let fresh = f.app.snapshot(now(), UTC).unwrap();
    assert_ne!(fresh.data_version, version);
    assert_eq!(fresh.tasks[0].title, "New title");
    f.app.apply(edit, now(), Some(fresh.data_version)).unwrap();
}

#[test]
fn deadline_history_checks_the_whole_moment_but_shows_only_changes() {
    let mut f = fixture();
    f.agent(json!({"type":"save_deadline","id":1,"date":"2030-05-01"}));
    let change = f.change(1);
    assert_eq!(
        change
            .fields
            .iter()
            .map(|f| f.field.as_str())
            .collect::<Vec<_>>(),
        ["date", "verified"]
    );
    f.agent(json!({"type":"save_deadline","id":1,"time":"20:00:00"}));
    f.refuse_undo(1);
    f.accept_undo(2);
    f.accept_undo(1);
    f.agent(json!({"type":"save_deadline","id":1,"clear_time":true}));
    let db = Connection::open(f.path()).unwrap();
    let after: String = db
        .query_row("SELECT after FROM changes WHERE id=3", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&after).unwrap(),
        json!({
            "date": "2030-04-01", "time": null, "zone": null, "verified": false,
        })
    );
    f.accept_undo(3);
    assert!(
        f.app
            .snapshot(now(), UTC)
            .unwrap()
            .projects
            .iter()
            .find(|p| p.id == 1)
            .unwrap()
            .deadlines[0]
            .verified
    );
}

#[test]
fn undo_of_legacy_moment_leaves_it_unverified() {
    let mut f = fixture();
    let db = Connection::open(f.path()).unwrap();
    db.execute(
        "UPDATE deadlines SET date='2030-05-01', time='20:00:00', verified=0 WHERE id=1",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO changes(at,agent,item,item_id,title,before,after) VALUES (?,'Demo','deadline',1,'Apply',?,?)",
        [
            now().to_rfc3339(),
            json!({"date":"2030-04-01","verified":true}).to_string(),
            json!({"date":"2030-05-01","verified":false}).to_string(),
        ],
    ).unwrap();
    f.accept_undo(1);
    let (date, time, verified): (String, String, bool) = db
        .query_row(
            "SELECT date,time,verified FROM deadlines WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        (date.as_str(), time.as_str(), verified),
        ("2030-04-01", "20:00:00", false)
    );
}

#[test]
fn only_undoing_a_creation_expires_the_pending_deletion() {
    let mut f = fixture();
    f.agent(json!({"type":"save_project","id":1,"notes":"Edited"}));
    f.agent(json!({"type":"save_project","stage_id":1,"name":"Gamma"}));
    let token = f.user(DeleteTask { id: 1 }).unwrap();
    f.accept_undo(1);
    f.user(UndoDelete { token });
    let token = f.user(DeleteTask { id: 1 }).unwrap();
    f.accept_undo(2);
    assert!(matches!(
        f.app.apply(UndoDelete { token }, now(), None),
        Err(Error::NotFound)
    ));
}

#[test]
fn out_of_range_dates_are_rejected_by_app_and_assistant() {
    let mut f = fixture();
    for date in ["0000-01-01", "+10000-01-01"] {
        let before = f.data();
        for action in [
            SaveTask {
                id: Some(1),
                title: "Task".into(),
                notes: String::new(),
                priority: Priority::Normal,
                due: Some(date.parse().unwrap()),
                projects: vec![link(1, "")],
            },
            SaveDeadline {
                id: Some(1),
                project_id: 1,
                label: "Deadline".into(),
                date: date.parse().unwrap(),
                time: None,
                zone: None,
                verified: false,
            },
        ] {
            assert!(matches!(
                f.app.apply(action, now(), None),
                Err(Error::Invalid(_))
            ));
        }
        for patch in [
            json!({"type":"save_task","id":1,"due":date}),
            json!({"type":"save_deadline","id":1,"date":date}),
        ] {
            assert!(matches!(f.try_agent(patch), Err(Error::Invalid(_))));
        }
        assert_eq!(f.data(), before);
        assert!(f.history().is_empty());
    }
    for date in ["0001-01-01", "9999-12-31"] {
        f.agent(json!({"type":"save_task","id":1,"due":date}));
        f.agent(json!({"type":"save_deadline","id":1,"date":date}));
    }
}

#[test]
fn cancellation_before_commit_rolls_back_the_write_and_history() {
    let f = fixture();
    let before = f.data();
    let mut agent = AgentStore::open(f.path()).unwrap();
    let checks = std::cell::Cell::new(0);
    let action =
        serde_json::from_value(json!({"type":"save_project","id":1,"notes":"Cancelled"})).unwrap();
    let result = agent.apply_cancellable("Demo", action, now(), || {
        checks.set(checks.get() + 1);
        checks.get() > 1
    });
    assert!(matches!(result, Err(Error::Cancelled)));
    assert_eq!(f.data(), before);
    assert!(f.history().is_empty());
}

#[test]
fn an_empty_field_patch_still_checks_its_area() {
    let mut f = fixture();
    let other = f
        .user(CreateArea {
            name: "Other area".into(),
            stages: vec![NewStage {
                name: "Start".into(),
                closed: false,
            }],
        })
        .unwrap();
    let field = f
        .user(SaveField {
            id: None,
            area_id: other,
            name: "Other field".into(),
            colored: false,
        })
        .unwrap();
    let before = f.data();
    assert!(matches!(f.try_agent(json!({
        "type":"save_project","id":1,"notes":"Should roll back","values":[{"field_id":field,"value":""}]
    })), Err(Error::Invalid(_))));
    assert_eq!(f.data(), before);
    assert!(f.history().is_empty());
}

#[test]
fn null_clear_flags_keep_the_due_date_and_deadline_time() {
    let f = fixture();
    let before = f.data();
    f.agent(json!({"type":"save_task","id":1,"clear_due":null}));
    f.agent(json!({"type":"save_deadline","id":1,"clear_time":null}));
    assert_eq!(f.data(), before);
    assert!(f.history().is_empty());
}

#[test]
fn chat_history_tracks_commits_from_concurrent_writers() {
    let f = fixture();
    let path = f.path();
    let day = now().date_naive();
    f.app.backup_daily(&path, day).unwrap();
    let writer = AgentStore::open(&path).unwrap();
    let database = writer.application_id().unwrap();
    assert_ne!(database, 0);

    let write = |title: &str| {
        serde_json::from_value(json!({
            "type": "save_project", "stage_id": 1, "name": title,
        }))
        .unwrap()
    };
    let start = std::sync::Barrier::new(2);
    let item_ids = thread::scope(|scope| {
        let workers = [("first", "Alpha turn"), ("second", "Beta turn")].map(|(turn, title)| {
            let path = &path;
            let start = &start;
            let write = &write;
            scope.spawn(move || {
                let mut agent = AgentStore::open(path).unwrap();
                start.wait();
                agent
                    .apply_for_turn("Same agent", write(title), now(), || false, Some(turn))
                    .unwrap()
            })
        });
        workers.map(|worker| worker.join().unwrap())
    });

    let mut writer = writer;
    // Cancel after the history row has been written inside the transaction.
    let checks = std::cell::Cell::new(0);
    let cancelled = || {
        checks.set(checks.get() + 1);
        checks.get() == 2
    };
    assert!(matches!(
        writer.apply_for_turn(
            "Same agent",
            write("Cancelled"),
            now(),
            cancelled,
            Some("first")
        ),
        Err(Error::Cancelled)
    ));
    let [first, second] = ["first", "second"].map(|turn| {
        let ids = writer.turn_change_ids(database, turn).unwrap();
        assert_eq!(ids.len(), 1);
        ids[0]
    });
    assert_ne!(first, second);
    let entries = f.app.changes(&[first, 999, second]).unwrap();
    assert_eq!(entries, [f.change(first), f.change(second)]);
    assert_eq!(
        entries
            .iter()
            .map(|entry| entry.item_id)
            .collect::<Vec<_>>(),
        item_ids
    );

    drop(writer);
    let mut app = Some(f.app);
    backup::restore_store(&mut app, &path, day, now()).unwrap();
    let mut writer = AgentStore::open(&path).unwrap();
    writer
        .apply_for_turn(
            "Same agent",
            write("New database"),
            now(),
            || false,
            Some("first"),
        )
        .unwrap();
    assert_ne!(writer.application_id().unwrap(), database);
    assert!(
        writer
            .turn_change_ids(database, "first")
            .unwrap()
            .is_empty()
    );
    assert_eq!(app.unwrap().history(10, None).unwrap()[0].id, 1);
}

fn new_area() -> Value {
    json!({"type":"create_area", "name":" Işık İzleri ",
           "stages":[{"name":" Start "},{"name":"Done","closed":true}], "fields":[" City ","Team"]})
}

#[test]
fn area_validation_is_atomic_and_names_match_search() {
    let f = fixture();
    let initial = f.data();
    for (key, value) in [
        ("id", json!(1)),
        ("name", json!(" ")),
        ("stages", json!([])),
        ("stages", json!(vec![json!({"name":"Open"}); 9])),
        ("stages", json!([{"name":"Open"},{"name":" "}])),
        ("stages", json!([{"name":"Open","id":1}])),
        ("fields", json!(vec!["A"; 9])),
        ("fields", json!(["A", " "])),
    ] {
        let mut input = new_area();
        input[key] = value;
        assert!(f.try_agent(input).is_err());
        assert_eq!(f.data(), initial);
        assert!(f.history().is_empty());
    }
    f.agent(new_area());
    for name in ["ışık izleri", "ISIK IZLERI", " İŞİK ızlerı "] {
        let mut duplicate = new_area();
        duplicate["name"] = json!(name);
        let error = f.try_agent(duplicate).unwrap_err();
        assert_eq!(error.code(), "duplicate_name");
        assert!(error.to_string().contains("Işık İzleri"));
    }
    assert_eq!(f.history().len(), 1);
}

#[test]
fn undo_projects_before_their_area_in_one_turn() {
    let mut f = fixture();
    let before = f.data();
    let mut writer = AgentStore::open(f.path()).unwrap();
    for action in [
        new_area(),
        json!({"type":"save_project","stage_id":3,"name":"Alpha","values":[{"field_id":3,"value":"East"}]}),
        json!({"type":"save_project","stage_id":4,"name":"Beta"}),
    ] {
        writer
            .apply_for_turn(
                "Claude Code",
                serde_json::from_value(action).unwrap(),
                now(),
                || false,
                Some("turn"),
            )
            .unwrap();
    }
    assert_eq!(
        writer
            .turn_change_ids(writer.application_id().unwrap(), "turn")
            .unwrap(),
        [1, 2, 3]
    );
    assert_eq!(
        f.history().iter().map(|c| c.id).collect::<Vec<_>>(),
        [3, 2, 1]
    );
    let change = f.change(1);
    assert_eq!(change.item, pimp_core::history::Item::Area);
    assert_eq!(change.title, "Işık İzleri");
    for (field, names) in [("fields", "City · Team"), ("stages", "Start · Done")] {
        assert!(
            change
                .fields
                .iter()
                .any(|c| c.field == field && c.new == names),
            "{change:?}"
        );
    }
    f.refuse_undo(1);
    f.accept_undo(3);
    f.refuse_undo(1);
    f.accept_undo(2);
    f.accept_undo(1);
    assert_eq!(f.data(), before);
    f.refuse_undo(1);
}

#[test]
fn changed_area_refuses_undo_without_disturbing_deletion_undo() {
    for action in [
        RenameArea {
            id: 2,
            name: "Changed".into(),
        },
        SaveStage {
            id: Some(3),
            area_id: 2,
            name: "Start".into(),
            closed: true,
        },
        SaveStage {
            id: None,
            area_id: 2,
            name: "Next".into(),
            closed: false,
        },
        ReorderStages {
            area_id: 2,
            stage_ids: vec![4, 3],
        },
        DeleteStage { id: 4 },
        SaveField {
            id: Some(3),
            area_id: 2,
            name: "City".into(),
            colored: true,
        },
        SaveField {
            id: Some(4),
            area_id: 2,
            name: "Group".into(),
            colored: false,
        },
        ReorderFields {
            area_id: 2,
            field_ids: vec![4, 3],
        },
        DeleteField { id: 3 },
        DeleteArea { id: 2 },
    ] {
        let mut f = fixture();
        f.agent(new_area());
        f.user(action);
        let token = f.user(DeleteTask { id: 1 }).unwrap();
        f.refuse_undo(1);
        f.user(UndoDelete { token });
    }
    let mut f = fixture();
    let token = f.user(DeleteTask { id: 1 }).unwrap();
    f.agent(new_area());
    f.user(UndoDelete { token });
    let token = f.user(DeleteTask { id: 1 }).unwrap();
    f.accept_undo(1);
    assert!(matches!(
        f.app.apply(UndoDelete { token }, now(), None),
        Err(Error::NotFound)
    ));
}
