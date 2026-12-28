use chrono::{DateTime, Duration, Utc};
use pimp_core::{
    Store,
    model::{Action::*, *},
};
use serde_json::json;

fn now() -> DateTime<Utc> {
    "2030-02-03T10:00:00Z".parse().unwrap()
}
fn read(db: &Store) -> Snapshot {
    db.snapshot(now(), chrono_tz::UTC).unwrap()
}
fn create(db: &mut Store, a: Action) -> Id {
    db.apply(a, now(), None).unwrap().unwrap()
}
fn edit(db: &mut Store, a: Action) {
    if matches!(
        a,
        DeleteProject { .. } | DeleteTask { .. } | DeleteLink { .. } | DeleteDeadline { .. }
    ) {
        create(db, a);
    } else {
        assert_eq!(db.apply(a, now(), None).unwrap(), None);
    }
}
fn reject(db: &mut Store, a: Action, code: &str) {
    let before = read(db);
    let e = db.apply(a, now(), None).unwrap_err();
    assert_eq!(e.code(), code);
    assert_eq!(
        serde_json::to_value(&e).unwrap(),
        json!({"code":code,"message":e.to_string()})
    );
    assert_eq!(read(db), before);
}
fn area(name: &str, stages: &[&str]) -> Action {
    CreateArea {
        name: name.into(),
        stages: stages
            .iter()
            .map(|s| NewStage {
                name: s.to_string(),
                closed: false,
            })
            .collect(),
    }
}
fn setup() -> (Store, Id, Id) {
    let mut db = Store::in_memory().unwrap();
    let id = create(&mut db, area(" Delta ", &[" Start "]));
    let stage = read(&db).areas[0].stages[0].id;
    (db, id, stage)
}
fn project(id: Option<Id>, area_id: Id, stage_id: Id, name: &str) -> Action {
    SaveProject {
        id,
        area_id,
        stage_id,
        name: name.into(),
        values: vec![],
        notes: "sample".into(),
        waiting: "reply".into(),
    }
}
fn task(id: Option<Id>, title: &str, ids: &[Id]) -> Action {
    SaveTask {
        id,
        title: title.into(),
        notes: "notes".into(),
        priority: Priority::Normal,
        due: None,
        projects: ids
            .iter()
            .map(|&project_id| TaskLink {
                project_id,
                note: format!("For {project_id}"),
            })
            .collect(),
    }
}

#[test]
fn areas_and_stages() {
    let (mut db, a, s) = setup();
    assert_eq!(read(&db).areas[0].name, "Delta");
    reject(&mut db, area(" ", &["x"]), "invalid");
    reject(&mut db, area("Partial", &["Valid", " "]), "invalid");
    reject(&mut db, area("Empty", &[]), "invalid");
    reject(
        &mut db,
        RenameArea {
            id: a,
            name: " ".into(),
        },
        "invalid",
    );
    edit(
        &mut db,
        RenameArea {
            id: a,
            name: " River ".into(),
        },
    );
    assert_eq!(read(&db).areas[0].name, "River");
    reject(&mut db, DeleteStage { id: s }, "last_stage");
    let stage = |id, area_id, name: &str| SaveStage {
        id,
        area_id,
        name: name.into(),
        closed: true,
    };
    let t = create(&mut db, stage(None, a, "End"));
    edit(&mut db, stage(Some(t), a, " Finished "));
    reject(&mut db, stage(None, a, " "), "invalid");
    let b = create(&mut db, area("Other", &["Ready"]));
    let other = read(&db).areas[1].stages[0].id;
    reject(&mut db, stage(Some(t), b, "Wrong"), "invalid");
    let order = |stage_ids| ReorderStages {
        area_id: a,
        stage_ids,
    };
    for bad in [vec![t], vec![t, t], vec![t, other]] {
        reject(&mut db, order(bad), "invalid");
    }
    reject(&mut db, order(vec![t, 999]), "not_found");
    edit(&mut db, order(vec![t, s]));
    let snap = read(&db);
    let stages = &snap.areas[0].stages;
    assert_eq!(stages[0].name, "Finished");
    assert!(stages[0].closed);
    assert_eq!(stages[1].name, "Start");
    edit(&mut db, DeleteStage { id: t });
    assert_eq!(read(&db).areas[0].stages.len(), 1);
}

fn board(db: &Store, stage: Id) -> Vec<Id> {
    let mut rows: Vec<_> = read(db)
        .projects
        .into_iter()
        .filter(|p| p.stage_id == stage)
        .map(|p| (p.position, p.id))
        .collect();
    rows.sort();
    rows.into_iter()
        .enumerate()
        .map(|(i, (pos, id))| {
            assert_eq!(pos, i as i64);
            id
        })
        .collect()
}

#[test]
fn board_moves() {
    let (mut db, a, s) = setup();
    let t = create(
        &mut db,
        SaveStage {
            id: None,
            area_id: a,
            name: "Next".into(),
            closed: false,
        },
    );
    let b = create(&mut db, area("Other", &["Other"]));
    let foreign = read(&db).areas[1].stages[0].id;
    let x = create(&mut db, project(None, a, s, "X"));
    let y = create(&mut db, project(None, a, s, "Y"));
    let z = create(&mut db, project(None, a, s, "Z"));
    let w = create(&mut db, project(None, a, t, "W"));
    reject(&mut db, DeleteStage { id: s }, "stage_not_empty");
    reject(&mut db, project(None, a, foreign, "Bad"), "invalid");
    reject(&mut db, project(Some(x), b, foreign, "Bad"), "invalid");
    reject(&mut db, project(None, a, s, " "), "invalid");
    let mov = |stage_id, index| MoveProject {
        id: x,
        stage_id,
        index,
    };
    reject(&mut db, mov(foreign, 0), "invalid");
    reject(&mut db, mov(s, 3), "invalid");
    reject(&mut db, mov(t, 2), "invalid");
    edit(&mut db, mov(s, 2));
    assert_eq!(board(&db, s), [y, z, x]);
    edit(&mut db, mov(s, 1));
    assert_eq!(board(&db, s), [y, x, z]);
    edit(&mut db, mov(t, 0));
    assert_eq!(board(&db, s), [y, z]);
    assert_eq!(board(&db, t), [x, w]);
    edit(&mut db, project(Some(x), a, t, " New "));
    assert_eq!(board(&db, t), [x, w]);
    assert_eq!(read(&db).projects[0].name, "New");
    edit(&mut db, project(Some(x), a, s, "New"));
    assert_eq!(board(&db, t), [w]);
    assert_eq!(board(&db, s), [y, z, x]);
    edit(&mut db, DeleteProject { id: z });
    assert_eq!(board(&db, s), [y, x]);
}

#[test]
fn shared_tasks_and_cascades() {
    let (mut db, a, s) = setup();
    let x = create(&mut db, project(None, a, s, "X"));
    let y = create(&mut db, project(None, a, s, "Y"));
    let b = create(&mut db, area("Other", &["First"]));
    let t = read(&db).areas[1].stages[0].id;
    let z = create(&mut db, project(None, b, t, "Z"));
    let id = create(&mut db, task(None, " Document ", &[x, y]));
    reject(&mut db, task(None, " ", &[x]), "invalid");
    reject(&mut db, task(Some(id), "New", &[]), "invalid");
    reject(&mut db, task(Some(id), "New", &[z, z]), "invalid");
    reject(&mut db, task(Some(id), "New", &[z, 999]), "not_found");
    edit(&mut db, SetTaskDone { id, done: true });
    db.apply(
        SetTaskDone { id, done: true },
        now() + Duration::hours(1),
        None,
    )
    .unwrap();
    edit(&mut db, task(Some(id), " Updated ", &[x, y, z]));
    let snap = read(&db);
    assert_eq!(snap.tasks[0].done_at, Some(now()));
    assert_eq!(snap.tasks[0].title, "Updated");
    for p in snap.projects {
        assert_eq!((p.tasks_done, p.tasks_total, p.next_task), (1, 1, None));
        assert_eq!(p.tasks[0].note, format!("For {}", p.id));
    }
    edit(&mut db, SetTaskDone { id, done: false });
    assert!(read(&db).tasks[0].done_at.is_none());
    create(&mut db, task(None, "Only X", &[x]));
    create(&mut db, task(None, "Only Y", &[y]));
    edit(&mut db, DeleteProject { id: x });
    assert_eq!(read(&db).tasks.len(), 2);
    edit(&mut db, DeleteArea { id: a });
    let snap = read(&db);
    assert_eq!(snap.tasks.len(), 1);
    assert_eq!(snap.tasks[0].project_ids, [z]);
    edit(&mut db, DeleteTask { id });
    assert!(read(&db).projects[0].tasks.is_empty());
}

fn link(id: Option<Id>, project_id: Id, title: &str, url: &str) -> Action {
    SaveLink {
        id,
        project_id,
        title: title.into(),
        url: url.into(),
    }
}
fn deadline(id: Option<Id>, project_id: Id, label: &str) -> Action {
    SaveDeadline {
        id,
        project_id,
        label: label.into(),
        date: now().date_naive(),
        time: None,
        zone: None,
        verified: id.is_some(),
    }
}

#[test]
fn links_deadlines_and_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("demo.sqlite");
    let mut db = Store::open(&path).unwrap();
    let a = create(&mut db, area("Demo", &["First"]));
    let s = read(&db).areas[0].stages[0].id;
    let p = create(&mut db, project(None, a, s, "Example"));
    let d = create(&mut db, deadline(None, p, "Test"));
    let l = create(&mut db, link(None, p, "Site", "https://example.org"));
    for url in [
        "javascript:void(0)",
        "file:///tmp/example",
        "ftp://example.org",
        "https://",
        "bad url",
    ] {
        reject(&mut db, link(Some(l), p, "Site", url), "invalid");
    }
    reject(&mut db, link(None, p, " ", "http://example.org"), "invalid");
    reject(&mut db, deadline(None, p, " "), "invalid");
    edit(&mut db, link(Some(l), p, "Site", "http://example.org"));
    edit(
        &mut db,
        link(Some(l), p, " Contact ", "mailto:info@example.org"),
    );
    edit(&mut db, deadline(Some(d), p, " Final "));
    let before = read(&db);
    assert_eq!(before.projects[0].links[0].title, "Contact");
    assert_eq!(before.projects[0].deadlines[0].label, "Final");
    assert!(before.projects[0].deadlines[0].verified);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(read(&db), before);
    edit(&mut db, DeleteLink { id: l });
    edit(&mut db, DeleteDeadline { id: d });
    assert!(read(&db).projects[0].links.is_empty());
    assert!(read(&db).projects[0].deadlines.is_empty());
    drop(db);
    let conn = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "wal"
    );
    conn.pragma_update(None, "user_version", 99).unwrap();
    assert!(matches!(
        Store::open(path),
        Err(pimp_core::Error::NewerVersion)
    ));
}

#[test]
fn unknown_ids() {
    let (mut db, a, s) = setup();
    let p = create(&mut db, project(None, a, s, "Demo"));
    let id = 999;
    for action in [
        RenameArea {
            id,
            name: "Unknown".into(),
        },
        DeleteArea { id },
        DeleteStage { id },
        SaveStage {
            id: Some(id),
            area_id: a,
            name: "Unknown".into(),
            closed: false,
        },
        ReorderStages {
            area_id: id,
            stage_ids: vec![],
        },
        project(Some(id), a, s, "Unknown"),
        project(None, a, id, "Unknown"),
        project(None, id, s, "Unknown"),
        MoveProject {
            id,
            stage_id: s,
            index: 0,
        },
        MoveProject {
            id: p,
            stage_id: id,
            index: 0,
        },
        DeleteProject { id },
        task(Some(id), "Unknown", &[p]),
        task(None, "Unknown", &[id]),
        SetTaskDone { id, done: true },
        DeleteTask { id },
        deadline(Some(id), p, "Due"),
        deadline(None, id, "Due"),
        DeleteDeadline { id },
        link(Some(id), p, "Site", "https://example.org"),
        link(None, id, "Site", "https://example.org"),
        DeleteLink { id },
    ] {
        reject(&mut db, action, "not_found");
    }
}

#[test]
fn area_fields_and_project_values() {
    let (mut db, a, s) = setup();
    assert!(read(&db).areas[0].fields.is_empty());
    let other = create(&mut db, area("Other", &["Start"]));
    let save_field = |id, area_id, name: &str, colored| SaveField {
        id,
        area_id,
        name: name.into(),
        colored,
    };
    let foreign = create(&mut db, save_field(None, other, "Other label", true));
    let first = create(&mut db, save_field(None, a, " Group ", true));
    let second = create(&mut db, save_field(None, a, "Label", true));
    let blank = create(&mut db, save_field(None, a, "Optional", false));
    let fields = read(&db).areas[0].fields.clone();
    assert_eq!(
        fields
            .iter()
            .map(|f| (f.id, f.name.as_str(), f.colored))
            .collect::<Vec<_>>(),
        [
            (first, "Group", false),
            (second, "Label", true),
            (blank, "Optional", false)
        ]
    );
    assert!(read(&db).areas[1].fields[0].colored);
    reject(
        &mut db,
        save_field(Some(second), a, " \t ", true),
        "invalid",
    );
    reject(
        &mut db,
        save_field(Some(foreign), a, "Wrong", true),
        "invalid",
    );
    edit(&mut db, save_field(Some(second), a, " Renamed ", false));
    assert!(read(&db).areas[0].fields.iter().all(|f| !f.colored));
    assert_eq!(read(&db).areas[0].fields[1].name, "Renamed");

    let value = |field_id, text: &str| FieldValue {
        field_id,
        value: text.into(),
    };
    let save = |id, name: &str, values| SaveProject {
        id,
        area_id: a,
        stage_id: s,
        name: name.into(),
        values,
        notes: "".into(),
        waiting: "".into(),
    };
    let p = create(
        &mut db,
        save(
            None,
            "Example",
            vec![
                value(second, " Blue "),
                value(blank, " \t "),
                value(first, "Group A"),
            ],
        ),
    );
    assert_eq!(
        read(&db).projects[0].values,
        [value(first, "Group A"), value(second, "Blue")]
    );
    reject(
        &mut db,
        save(
            Some(p),
            "Changed",
            vec![value(first, "Changed"), value(foreign, "")],
        ),
        "invalid",
    );
    reject(
        &mut db,
        save(
            Some(p),
            "Changed",
            vec![value(first, ""), value(first, "Duplicate")],
        ),
        "invalid",
    );
    reject(
        &mut db,
        save(None, "Extra", vec![value(foreign, "Wrong")]),
        "invalid",
    );

    let order = |field_ids| ReorderFields {
        area_id: a,
        field_ids,
    };
    reject(&mut db, order(vec![first, second]), "invalid");
    reject(&mut db, order(vec![first, second, first]), "invalid");
    reject(&mut db, order(vec![first, foreign, blank]), "invalid");
    edit(&mut db, order(vec![blank, second, first]));
    assert_eq!(
        read(&db).projects[0].values,
        [value(second, "Blue"), value(first, "Group A")]
    );
    edit(
        &mut db,
        save(Some(p), "Example", vec![value(first, "Group B")]),
    );
    assert_eq!(read(&db).projects[0].values, [value(first, "Group B")]);
    edit(&mut db, DeleteField { id: first });
    assert!(read(&db).projects[0].values.is_empty());
    edit(&mut db, DeleteField { id: blank });
    let new = create(&mut db, save_field(None, a, "New", true));
    assert_eq!(
        read(&db).areas[0]
            .fields
            .iter()
            .map(|f| f.id)
            .collect::<Vec<_>>(),
        [second, new]
    );
}

#[test]
fn next_deadline_skips_closed_and_elapsed_but_keeps_late_projects() {
    let (mut db, a, s) = setup();
    let closed = create(
        &mut db,
        SaveStage {
            id: None,
            area_id: a,
            name: "Closed".into(),
            closed: true,
        },
    );
    let archived = create(&mut db, project(None, a, closed, "Archived"));
    let p = create(&mut db, project(None, a, s, "First"));
    let q = create(&mut db, project(None, a, s, "Second"));
    let timed = |project_id, hour| SaveDeadline {
        id: None,
        project_id,
        label: "Review".into(),
        date: now().date_naive(),
        time: chrono::NaiveTime::from_hms_opt(hour, 0, 0),
        zone: Some(chrono_tz::UTC),
        verified: true,
    };
    create(&mut db, timed(archived, 11));
    create(&mut db, timed(p, 9));
    assert_eq!(read(&db).next_deadline, None);
    let date_only = create(&mut db, deadline(None, q, "Date only"));
    create(&mut db, timed(q, 14));
    let first = create(&mut db, timed(p, 13));
    create(&mut db, timed(q, 13));
    assert_eq!(
        read(&db).next_deadline,
        Some(NextDeadline {
            project_id: p,
            deadline_id: first
        })
    );
    let west = db.snapshot(now(), chrono_tz::Pacific::Pago_Pago).unwrap();
    assert_eq!(west.next_deadline.unwrap().deadline_id, first);
    // In Auckland the timed deadlines fall tomorrow, after the date-only deadline.
    let east = db.snapshot(now(), chrono_tz::Pacific::Auckland).unwrap();
    assert_eq!(east.next_deadline.unwrap().deadline_id, date_only);
}

#[test]
fn completed_tasks_follow_local_midnight_and_ignore_future_timestamps() {
    for zone in [chrono_tz::Asia::Tokyo, chrono_tz::America::New_York] {
        let (mut db, a, s) = setup();
        let p = create(&mut db, project(None, a, s, "Test"));
        let midnight = now()
            .date_naive()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_local_timezone(zone)
            .unwrap()
            .to_utc();
        let mut finish = |seconds| {
            let id = create(&mut db, task(None, "Task", &[p]));
            db.apply(
                SetTaskDone { id, done: true },
                midnight + Duration::seconds(seconds),
                None,
            )
            .unwrap();
            id
        };
        finish(-6 * 86400 - 1);
        finish(-6 * 86400);
        finish(-1);
        let first = finish(0);
        let last = finish(60);
        finish(61);
        finish(86400);
        let snapshot = db.snapshot(midnight + Duration::seconds(60), zone).unwrap();
        assert_eq!(snapshot.done_by_day, [1, 0, 0, 0, 0, 1, 2]);
        assert_eq!(snapshot.done_today, [last, first]);
    }
}

#[test]
fn restore_deleted_rows_and_preserve_intervening_changes() {
    let (mut db, a, s) = setup();
    let field_id = create(
        &mut db,
        SaveField {
            id: None,
            area_id: a,
            name: "Label".into(),
            colored: false,
        },
    );
    let mut first = project(None, a, s, "First");
    if let SaveProject { values, .. } = &mut first {
        values.push(FieldValue {
            field_id,
            value: "Blue".into(),
        });
    }
    let p = create(&mut db, first);
    let q = create(&mut db, project(None, a, s, "Second"));
    let shared = create(&mut db, task(None, "Shared", &[p, q]));
    let solo = create(&mut db, task(None, "Solo", &[p]));
    edit(
        &mut db,
        SetTaskStarred {
            id: solo,
            starred: true,
        },
    );
    edit(
        &mut db,
        SetTaskDone {
            id: solo,
            done: true,
        },
    );
    let d = create(&mut db, deadline(None, p, "Apply"));
    let l = create(&mut db, link(None, p, "Site", "https://example.org"));
    for action in [
        DeleteTask { id: shared },
        DeleteDeadline { id: d },
        DeleteLink { id: l },
        DeleteProject { id: p },
    ] {
        let before = read(&db);
        let token = create(&mut db, action);
        edit(&mut db, UndoDelete { token });
        assert_eq!(read(&db), before);
        reject(&mut db, UndoDelete { token }, "not_found");
    }
    let old = create(&mut db, DeleteLink { id: l });
    let token = create(&mut db, DeleteProject { id: p });
    reject(&mut db, UndoDelete { token: old }, "not_found");
    edit(
        &mut db,
        SetTaskStarred {
            id: shared,
            starred: true,
        },
    );
    edit(&mut db, UndoDelete { token });
    let restored = read(&db);
    assert!(restored.tasks.iter().all(|t| t.starred));
    assert!(restored.projects.iter().all(|p| p.links.is_empty()));
    let token = create(&mut db, DeleteProject { id: p });
    edit(&mut db, DeleteField { id: field_id });
    let before = read(&db);
    assert!(db.apply(UndoDelete { token }, now(), None).is_err());
    assert_eq!(read(&db), before);
}

#[test]
fn stars_survive_edits_completion_reopening_and_closed_projects() {
    let (mut db, a, s) = setup();
    let p = create(&mut db, project(None, a, s, "First"));
    let q = create(&mut db, project(None, a, s, "Second"));
    let id = create(&mut db, task(None, "Shared", &[p, q]));
    assert_eq!(read(&db).today.upcoming, [id]);
    edit(&mut db, SetTaskStarred { id, starred: true });
    let mut update = task(Some(id), "Changed", &[p, q]);
    if let SaveTask { due, .. } = &mut update {
        *due = Some(now().date_naive() - Duration::days(1));
    }
    edit(&mut db, update);
    let snap = read(&db);
    assert!(snap.tasks[0].overdue);
    assert_eq!(
        snap.today,
        Today {
            starred: vec![id],
            ..Today::default()
        }
    );
    edit(&mut db, SetTaskDone { id, done: true });
    let snap = read(&db);
    assert!(!snap.tasks[0].overdue);
    assert_eq!(snap.today, Today::default());
    assert_eq!(snap.starred_done_today, 1);
    assert_eq!(
        db.snapshot(now() + Duration::days(1), chrono_tz::UTC)
            .unwrap()
            .starred_done_today,
        0
    );
    edit(&mut db, SetTaskDone { id, done: false });
    edit(
        &mut db,
        SaveStage {
            id: Some(s),
            area_id: a,
            name: "Closed".into(),
            closed: true,
        },
    );
    assert_eq!(read(&db).today.starred, [id]);
    assert_eq!(read(&db).starred_done_today, 0);
    edit(&mut db, SetTaskStarred { id, starred: false });
    assert_eq!(read(&db).today, Today::default());
}

#[test]
fn area_names_use_turkish_case_and_allow_legacy_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    let mut db = Store::open(&path).unwrap();
    let id = create(&mut db, area(" İZMİR ", &["Start"]));
    create(&mut db, area("IĞDIR", &["Start"]));
    reject(&mut db, area(" izmir", &["Start"]), "duplicate_name");
    reject(
        &mut db,
        RenameArea {
            id,
            name: "ığdır ".into(),
        },
        "duplicate_name",
    );
    rusqlite::Connection::open(path)
        .unwrap()
        .execute("INSERT INTO areas(name) VALUES ('izmir')", [])
        .unwrap();
    edit(
        &mut db,
        RenameArea {
            id,
            name: "izmir".into(),
        },
    );
    edit(
        &mut db,
        RenameArea {
            id,
            name: "New".into(),
        },
    );
}

#[test]
fn completion_target_follows_stage_order_and_wraps_only_for_finished_tasks() {
    let (mut db, area_id, start) = setup();
    let p = create(&mut db, project(None, area_id, start, "Example"));
    let target = |db: &Store| read(db).projects[0].completion_stage;
    let t = create(&mut db, task(None, "Check", &[p]));
    edit(&mut db, SetTaskDone { id: t, done: true });
    assert_eq!(target(&db), None);
    let closed = |name: &str| SaveStage {
        id: None,
        area_id,
        name: name.into(),
        closed: true,
    };
    let first = create(&mut db, closed("Submitted"));
    let last = create(&mut db, closed("Accepted"));
    let order = |stage_ids| ReorderStages { area_id, stage_ids };
    assert_eq!(target(&db), Some(first));
    edit(&mut db, order(vec![first, start, last]));
    assert_eq!(target(&db), Some(last));
    edit(&mut db, order(vec![first, last, start]));
    assert_eq!(target(&db), Some(first));
    edit(
        &mut db,
        MoveProject {
            id: p,
            stage_id: last,
            index: 0,
        },
    );
    assert_eq!(target(&db), None);
    edit(
        &mut db,
        MoveProject {
            id: p,
            stage_id: start,
            index: 0,
        },
    );
    edit(&mut db, SetTaskDone { id: t, done: false });
    assert_eq!(target(&db), None);
    edit(&mut db, DeleteTask { id: t });
    assert_eq!(target(&db), None);
}

#[test]
fn unrelated_area_stage_and_field_deletions_expire_undo() {
    let (mut db, a, s) = setup();
    let other = create(&mut db, area("Other", &["Ready"]));
    let stage = create(
        &mut db,
        SaveStage {
            id: None,
            area_id: a,
            name: "Extra".into(),
            closed: false,
        },
    );
    let field = create(
        &mut db,
        SaveField {
            id: None,
            area_id: a,
            name: "Extra".into(),
            colored: false,
        },
    );
    for action in [
        DeleteArea { id: other },
        DeleteStage { id: stage },
        DeleteField { id: field },
    ] {
        let id = create(&mut db, project(None, a, s, "Sample"));
        let token = create(&mut db, DeleteProject { id });
        edit(&mut db, action);
        reject(&mut db, UndoDelete { token }, "not_found");
    }
}
