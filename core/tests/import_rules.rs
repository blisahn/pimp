use chrono::{DateTime, Duration, Utc};
use pimp_core::{
    Store,
    model::{Health::*, Snapshot},
};
use serde_json::{Value, json};
use std::{fs, process::Command};

fn now() -> DateTime<Utc> {
    "2030-01-01T22:00:00Z".parse().unwrap()
}
fn load(projects: Value, tasks: Value) -> Store {
    let mut db = Store::in_memory().unwrap();
    let file = tempfile::NamedTempFile::new().unwrap();
    fs::write(file.path(),json!({"area":"Demo","stages":[{"name":"Open"},{"name":"Closed","closed":true}],"projects":projects,"tasks":tasks}).to_string()).unwrap();
    db.import(file.path(), now()).unwrap();
    db
}
fn snapshot(db: &Store) -> Snapshot {
    db.snapshot(now(), chrono_tz::UTC).unwrap()
}

#[test]
fn health_order_days_and_focus() {
    let db = load(
        json!([
            {"key":"none","name":"None","stage":"Open"},
            {"key":"done","name":"Done","stage":"Closed","deadlines":[{"label":"Past","date":"2029-12-31"}]},
            {"key":"15","name":"Far","stage":"Open","deadlines":[{"label":"Far","date":"2030-01-16"}]},
            {"key":"14","name":"Near","stage":"Open","deadlines":[{"label":"Near","date":"2030-01-15"}]},
            {"key":"late","name":"Late","stage":"Open","deadlines":[{"label":"Next","date":"2030-01-03"},{"label":"Past","date":"2029-12-30"}]},
            {"key":"empty","name":"Empty","stage":"Open","deadlines":[{"label":"Today","date":"2030-01-01"}]},
            {"key":"past","name":"Past","stage":"Open","deadlines":[{"label":"First","date":"2029-12-28"},{"label":"Last","date":"2029-12-31"}]}
        ]),
        json!([
            {"title":"Shared","priority":"normal","projects":[{"key":"late"},{"key":"14"},{"key":"15"}]},
            {"title":"Today","priority":"low","due":"2030-01-01","projects":[{"key":"none"}]},
            {"title":"Tomorrow","priority":"high","due":"2030-01-02","projects":[{"key":"15"}]},
            {"title":"Yesterday","priority":"normal","due":"2029-12-31","projects":[{"key":"none"}]},
            {"title":"Risk","priority":"high","projects":[{"key":"14"}]},
            {"title":"Closed","priority":"high","projects":[{"key":"done"}]},
            {"title":"Finished","priority":"high","done":true,"due":"2029-12-01","projects":[{"key":"late"}]}
        ]),
    );
    let snap = snapshot(&db);
    let summary: Vec<_> = snap
        .projects
        .iter()
        .map(|p| (p.name.as_str(), p.health, p.days_left))
        .collect();
    assert_eq!(
        summary,
        [
            ("Past", Late, Some(-1)),
            ("Late", Late, Some(2)),
            ("Near", AtRisk, Some(14)),
            ("Empty", OnTrack, Some(0)),
            ("Far", OnTrack, Some(15)),
            ("None", OnTrack, None),
            ("Done", Done, Some(-1))
        ]
    );
    assert_eq!(snap.today.overdue, [4]);
    assert_eq!(snap.today.due_today, [2]);
    assert_eq!(snap.today.upcoming, [1, 5, 3]);
    assert_eq!(snap.projects[1].deadlines[0].label, "Past");
    assert!(!snap.projects[1].deadlines[0].verified);
    assert_eq!(snap.projects[1].next_task, Some(1));
    assert_eq!(snap.projects[2].next_task, Some(5));
    assert_eq!(snap.tasks[6].done_at, Some(now()));
}

#[test]
fn task_order() {
    let tasks:Vec<_>=[("low",None,false),("high",None,false),("high",Some("2030-02-02"),false),("high",Some("2030-02-01"),false),("high",Some("2030-02-01"),false),("high",None,true),("normal",None,false)]
        .into_iter().map(|(priority,due,done)|json!({"title":"Example","priority":priority,"due":due,"done":done,"projects":[{"key":"x"}]})).collect();
    let db = load(
        json!([{"key":"x","name":"Example","stage":"Open"}]),
        json!(tasks),
    );
    let snap = snapshot(&db);
    let p = &snap.projects[0];
    assert_eq!(
        p.tasks.iter().map(|t| t.task_id).collect::<Vec<_>>(),
        [4, 5, 3, 2, 7, 1, 6]
    );
    assert_eq!((p.tasks_done, p.tasks_total, p.next_task), (1, 7, Some(4)));
    assert_eq!(snap.today.upcoming, [4]);
}

#[test]
fn local_midnight_and_exact_instant() {
    let db = load(
        json!([{"key":"x","name":"Example","stage":"Open","deadlines":[
            {"label":"Exact","date":"2030-01-01","time":"17:00:00","zone":"America/New_York","verified":true},
            {"label":"Date","date":"2030-01-02"},
            {"label":"No zone","date":"2030-01-02","time":"00:01:00"},
            {"label":"No time","date":"2030-01-02","zone":"Asia/Tokyo"}
        ]}]),
        json!([]),
    );
    let zone = chrono_tz::Europe::Istanbul;
    let snap = db.snapshot(now(), zone).unwrap();
    assert_eq!(snap.local_date.to_string(), "2030-01-02");
    let ds = &snap.projects[0].deadlines;
    assert_eq!(
        ds[0].local.unwrap().to_rfc3339(),
        "2030-01-02T01:00:00+03:00"
    );
    assert_eq!(ds[0].zone, Some(chrono_tz::America::New_York));
    assert!(ds.iter().all(|d| d.days_left == 0 && !d.passed));
    assert!(ds[1..].iter().all(|d| d.local.is_none()));
    let later = db.snapshot(now() + Duration::seconds(1), zone).unwrap();
    assert!(later.projects[0].deadlines[0].passed);
    assert_eq!(later.projects[0].health, Late);
    assert!(later.projects[0].deadlines[1..].iter().all(|d| !d.passed));
    let next = db.snapshot(now() + Duration::hours(23), zone).unwrap();
    assert!(
        next.projects[0]
            .deadlines
            .iter()
            .all(|d| d.passed && d.days_left == -1)
    );
}

#[test]
fn dst_gap_and_overlap() {
    let db = load(
        json!([{"key":"x","name":"Example","stage":"Open","deadlines":[
            {"label":"Gap","date":"2025-03-09","time":"02:30:00","zone":"America/New_York"},
            {"label":"Overlap","date":"2025-11-02","time":"01:30:00","zone":"America/New_York"}
        ]}]),
        json!([]),
    );
    for d in &snapshot(&db).projects[0].deadlines {
        assert!(d.local.is_none() && d.time.is_some() && d.zone.is_some() && d.passed);
    }
}

fn fixture() -> Value {
    json!({"area":" Delta ","stages":[{"name":"Start"}],
        "projects":[{"key":"a","stage":"Start","name":"Science","institution":"Demo College","country":"XY","notes":"Example","waiting":"Reply",
        "links":[{"title":"Program","url":"https://example.org"}],"deadlines":[{"date":"2030-02-01","label":"Application"}]}],
        "tasks":[{"title":"Record","priority":"normal","notes":"Sample","due":null,"done":true,"projects":[{"key":"a","note":"Two copies"}]}]})
}

#[test]
fn import_is_atomic() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let mut db = Store::in_memory().unwrap();
    let original = snapshot(&db);
    for (pointer, value) in [
        ("/tasks/0/projects/0/key", json!("bad")),
        ("/projects/0/stage", json!("bad")),
        ("/projects/0/links/0/url", json!("file:///example")),
        ("/projects/0/deadlines/0/date", json!("2030-02-30")),
        ("/projects/0/deadlines/0/date", json!("0000-01-01")),
        ("/tasks/0/due", json!("+10000-01-01")),
        (
            "/projects",
            json!([fixture()["projects"][0], fixture()["projects"][0]]),
        ),
        ("/stages", json!([{"name":"Start"},{"name":" Start "}])),
        ("/tasks/0/projects", json!([])),
        ("/stages/0", json!({"name":"Start","unexpected":true})),
    ] {
        let mut input = fixture();
        *input.pointer_mut(pointer).unwrap() = value;
        fs::write(file.path(), input.to_string()).unwrap();
        assert_eq!(db.import(file.path(), now()).unwrap_err().code(), "invalid");
        assert_eq!(snapshot(&db), original);
    }
    fs::write(file.path(), fixture().to_string()).unwrap();
    let id = db.import(file.path(), now()).unwrap();
    let imported = snapshot(&db);
    assert_eq!(imported.areas[0].id, id);
    assert_eq!(imported.areas[0].name, "Delta");
    assert_eq!(imported.projects[0].tasks[0].note, "Two copies");
    assert_eq!(imported.projects[0].links[0].title, "Program");
    assert_eq!(imported.projects[0].deadlines[0].label, "Application");
    assert_eq!(
        db.import(file.path(), now()).unwrap_err().code(),
        "duplicate_name"
    );
    assert_eq!(snapshot(&db), imported);
}

#[test]
fn cli_import() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("example.json");
    let path = dir.path().join("example.sqlite");
    fs::write(&file, fixture().to_string()).unwrap();
    let run = || {
        Command::new(env!("CARGO_BIN_EXE_import"))
            .arg(&file)
            .arg(&path)
            .output()
            .unwrap()
            .status
            .success()
    };
    assert!(run());
    assert!(!run());
    assert_eq!(snapshot(&Store::open(path).unwrap()).projects.len(), 1);
}

#[test]
fn import_maps_only_used_legacy_fields() {
    let db = load(
        json!([
            {"key":"a","name":"Both","stage":"Open","institution":" Fiction College ","country":" XY "},
            {"key":"b","name":"Partial","stage":"Open","institution":"\t","country":" ZZ "},
            {"key":"c","name":"Blank","stage":"Open","country":"\n"}
        ]),
        json!([]),
    );
    let snap = snapshot(&db);
    let fields = &snap.areas[0].fields;
    assert_eq!(
        fields
            .iter()
            .map(|f| (f.name.as_str(), f.colored))
            .collect::<Vec<_>>(),
        [("Üniversite", false), ("Ülke", true)]
    );
    let values = |i: usize| {
        snap.projects[i]
            .values
            .iter()
            .map(|v| (v.field_id, v.value.as_str()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        values(0),
        [(fields[0].id, "Fiction College"), (fields[1].id, "XY")]
    );
    assert_eq!(values(1), [(fields[1].id, "ZZ")]);
    assert!(values(2).is_empty());

    for (project, expected) in [
        (json!({"country":"XY"}), vec![("Ülke", true)]),
        (
            json!({"institution":"Fiction College"}),
            vec![("Üniversite", false)],
        ),
        (json!({"institution":"\n","country":" "}), vec![]),
    ] {
        let mut entry = json!({"key":"a","name":"Example","stage":"Open"});
        entry
            .as_object_mut()
            .unwrap()
            .extend(project.as_object().unwrap().clone());
        let snap = snapshot(&load(json!([entry]), json!([])));
        assert_eq!(
            snap.areas[0]
                .fields
                .iter()
                .map(|f| (f.name.as_str(), f.colored))
                .collect::<Vec<_>>(),
            expected
        );
    }
}
