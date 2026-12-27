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
        self.app.apply(action, now()).unwrap()
    }
    fn try_agent(&self, action: Value) -> Result<Id, Error> {
        let action: AgentAction = serde_json::from_value(action)?;
        AgentStore::open(self.path())?.apply("Codex", action, now())
    }
    fn agent(&self, action: Value) -> Id {
        self.try_agent(action).unwrap()
    }
    fn undo(&mut self, id: Id) -> Result<Option<Id>, Error> {
        self.app.apply(UndoChange { id }, now())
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
    for (version, older) in [(3, true), (5, false)] {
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
