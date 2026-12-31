use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

use chrono::{DateTime, NaiveDate, Utc};
use pimp_core::{
    Store,
    backup::{self, DailyBackups},
    model::{Action::*, FieldValue, Id, NewStage, Priority, TaskLink},
};
use serde_json::{Value, json};
use tempfile::TempDir;

const IO_TIMEOUT: Duration = Duration::from_secs(5);

fn fixed_now() -> DateTime<Utc> {
    "2030-02-03T10:00:00Z".parse().unwrap()
}

struct Fixture {
    dir: TempDir,
    db_path: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("pimp.db");
        let mut store = Store::open(&db_path).unwrap();
        let now = fixed_now();

        let stage = |name: &str, closed: bool| NewStage {
            name: name.into(),
            closed,
        };
        store
            .apply(
                CreateArea {
                    name: "Master's".into(),
                    stages: vec![stage("Researching", false), stage("Submitted", true)],
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SaveField {
                    id: None,
                    area_id: 1,
                    name: "City".into(),
                    colored: true,
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SaveField {
                    id: None,
                    area_id: 1,
                    name: "Language".into(),
                    colored: false,
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SaveProject {
                    id: None,
                    area_id: 1,
                    stage_id: 1,
                    name: "Northwind MSc".into(),
                    values: vec![
                        FieldValue {
                            field_id: 1,
                            value: "Bremen".into(),
                        },
                        FieldValue {
                            field_id: 2,
                            value: "English".into(),
                        },
                    ],
                    notes: "Check transcript rules.".into(),
                    waiting: "Advisor reply".into(),
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SaveProject {
                    id: None,
                    area_id: 1,
                    stage_id: 2,
                    name: "Southbay MSc".into(),
                    values: vec![FieldValue {
                        field_id: 1,
                        value: "Izmir".into(),
                    }],
                    notes: "Already submitted.".into(),
                    waiting: String::new(),
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SaveTask {
                    id: None,
                    title: "Draft statement".into(),
                    notes: "Keep under 1000 words".into(),
                    priority: Priority::High,
                    due: NaiveDate::from_ymd_opt(2030, 3, 1),
                    projects: vec![TaskLink {
                        project_id: 1,
                        note: "Mention lab focus".into(),
                    }],
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SetTaskStarred {
                    id: 1,
                    starred: true,
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SaveTask {
                    id: None,
                    title: "Pay portal fee".into(),
                    notes: "Receipt saved".into(),
                    priority: Priority::Normal,
                    due: None,
                    projects: vec![TaskLink {
                        project_id: 2,
                        note: "Done last week".into(),
                    }],
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(SetTaskDone { id: 2, done: true }, now, None)
            .unwrap();
        store
            .apply(
                SaveDeadline {
                    id: None,
                    project_id: 1,
                    label: "Main intake".into(),
                    date: NaiveDate::from_ymd_opt(2030, 4, 15).unwrap(),
                    time: "17:00:00".parse().ok(),
                    zone: Some(chrono_tz::Europe::Berlin),
                    verified: true,
                },
                now,
                None,
            )
            .unwrap();
        store
            .apply(
                SaveLink {
                    id: None,
                    project_id: 1,
                    title: "Program portal".into(),
                    url: "https://example.org/msc".into(),
                },
                now,
                None,
            )
            .unwrap();

        Self { dir, db_path }
    }

    fn store(&self) -> Store {
        Store::open(&self.db_path).unwrap()
    }
}

struct McpClient {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Result<Value, String>>,
    next_id: i64,
}

impl McpClient {
    fn spawn(db_path: Option<&Path>, xdg_dir: &Path) -> Self {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_pimp-mcp"));
        if let Some(path) = db_path {
            cmd.arg("--db").arg(path);
        }
        cmd.env("XDG_DATA_HOME", xdg_dir).env("HOME", xdg_dir);
        Self::spawn_command(cmd)
    }

    fn spawn_command(mut cmd: Command) -> Self {
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();

        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(text) => {
                        let parsed = serde_json::from_str::<Value>(&text)
                            .map_err(|e| format!("invalid JSON on stdout: {e}: {text:?}"));
                        let err = parsed.is_err();
                        if tx.send(parsed).is_err() || err {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(format!("stdout read error: {e}")));
                        break;
                    }
                }
            }
        });

        Self {
            child,
            stdin: Some(stdin),
            lines: rx,
            next_id: 1,
        }
    }

    fn send(&mut self, msg: &Value) {
        let stdin = self.stdin.as_mut().expect("stdin already closed");
        let line = serde_json::to_string(msg).unwrap();
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
    }

    fn recv_with_timeout(&self) -> Option<Value> {
        match self.lines.recv_timeout(IO_TIMEOUT) {
            Ok(Ok(val)) => Some(val),
            Ok(Err(err)) => panic!("{err}"),
            Err(mpsc::RecvTimeoutError::Disconnected) => None,
            Err(mpsc::RecvTimeoutError::Timeout) => panic!("timed out waiting for MCP stdout"),
        }
    }

    fn request(&mut self, method: &str, params: Option<Value>) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let mut req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
        });
        if let Some(p) = params {
            req["params"] = p;
        }
        self.send(&req);

        loop {
            let msg = self
                .recv_with_timeout()
                .expect("server closed stdout before responding");
            if msg.get("id") == Some(&json!(id)) {
                return msg;
            }
        }
    }

    fn initialize(&mut self, name: &str, title: Option<&str>) -> Value {
        let mut client_info = json!({ "name": name, "version": "1.0.0" });
        if let Some(title) = title {
            client_info["title"] = json!(title);
        }
        let resp = self.request(
            "initialize",
            Some(json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": client_info,
            })),
        );
        assert!(resp.get("error").is_none(), "initialize failed: {resp}");
        self.send(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
        }));
        resp["result"].clone()
    }

    fn call_tool(&mut self, name: &str, arguments: Value) -> Value {
        let resp = self.request(
            "tools/call",
            Some(json!({
                "name": name,
                "arguments": arguments,
            })),
        );
        assert!(
            resp.get("error").is_none(),
            "unexpected protocol error for {name}: {resp}"
        );
        resp["result"].clone()
    }

    fn call_ok(&mut self, name: &str, arguments: Value) -> Value {
        let res = self.call_tool(name, arguments);
        assert_ne!(
            res.get("isError"),
            Some(&json!(true)),
            "unexpected tool error for {name}: {res}"
        );
        res["structuredContent"].clone()
    }

    fn call_err(&mut self, name: &str, arguments: Value) -> String {
        let res = self.call_tool(name, arguments);
        assert_eq!(
            res.get("isError"),
            Some(&json!(true)),
            "expected tool error for {name}, got: {res}"
        );
        res["content"][0]["text"]
            .as_str()
            .expect("error content should be text")
            .to_owned()
    }

    fn close_and_wait(mut self) -> ExitStatus {
        drop(self.stdin.take());
        while let Some(_msg) = self.recv_with_timeout() {}
        let deadline = Instant::now() + IO_TIMEOUT;
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for pimp-mcp to exit after stdin closed"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for McpClient {
    fn drop(&mut self) {
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[test]
fn initialize_and_tools_list() {
    let f = Fixture::new();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    let init = client.initialize("codex-cli", Some("Codex"));
    assert_eq!(init["serverInfo"]["name"], "pimp-mcp");
    let instructions = init["instructions"].as_str().unwrap();
    assert!(instructions.contains("overview"));
    assert!(instructions.contains("verified"));
    assert!(instructions.contains("save_link"));
    assert!(instructions.contains("undo"));
    assert!(instructions.contains("content"));

    let resp = client.request("tools/list", None);
    let tools = resp["result"]["tools"].as_array().unwrap();
    let mut names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    names.sort();
    assert_eq!(
        names,
        [
            "create_area",
            "get_project",
            "list_tasks",
            "overview",
            "save_deadline",
            "save_link",
            "save_project",
            "save_task",
            "search",
        ]
    );
    assert!(!names.iter().any(|n| n.contains("delete")));

    for tool in tools {
        let name = tool["name"].as_str().unwrap();
        let ann = &tool["annotations"];
        assert_eq!(ann["openWorldHint"], json!(false), "{name}");
        assert!(
            tool["description"].as_str().is_some_and(|d| !d.is_empty()),
            "{name}"
        );
        if matches!(name, "overview" | "get_project" | "list_tasks" | "search") {
            assert_eq!(ann["readOnlyHint"], json!(true), "{name}");
        } else {
            assert_eq!(ann["readOnlyHint"], json!(false), "{name}");
            assert_eq!(ann["destructiveHint"], json!(false), "{name}");
        }
    }

    assert!(client.close_and_wait().success());
}

#[test]
fn no_mcp_tool_exposes_or_changes_memory() {
    const GENERAL: &str = "FictionalGeneralMemory";
    const PROJECT: &str = "FictionalProjectMemory";
    const SKIP: &str = "FictionalSkippedMemory";
    let f = Fixture::new();
    let mut store = f.store();
    for (project_id, text) in [(None, GENERAL), (Some(1), PROJECT)] {
        store
            .apply(
                serde_json::from_value(json!({
                    "type":"save_memory","project_id":project_id,"kind":"note","text":text,
                }))
                .unwrap(),
                fixed_now(),
                None,
            )
            .unwrap();
    }
    let entries = store.memories().unwrap();
    let db = rusqlite::Connection::open(&f.db_path).unwrap();
    db.execute(
        "INSERT INTO memory_skips(project_id,text,skipped_at) VALUES (1,?,'2030-02-03T10:00:00Z')",
        [SKIP],
    )
    .unwrap();

    let mut cmd = Command::new(env!("CARGO_BIN_EXE_pimp-mcp"));
    cmd.arg("--db")
        .arg(&f.db_path)
        .args(["--chat-turn", "1234567890abcdef1234567890abcdef"]);
    let mut client = McpClient::spawn_command(cmd);
    client.initialize("fixture", None);
    let listed = client.request("tools/list", None);
    let tools = listed["result"]["tools"].as_array().unwrap();
    let inputs = [
        ("overview", json!({})),
        ("get_project", json!({"id":1})),
        ("list_tasks", json!({"project_id":1,"include_done":true})),
        ("search", json!({"query":"Fictional"})),
        (
            "create_area",
            json!({"name":"Example area","stages":[{"name":"Start"}]}),
        ),
        ("save_project", json!({"id":1,"name":"Example project"})),
        ("save_task", json!({"id":1,"title":"Example task"})),
        ("save_deadline", json!({"id":1,"label":"Example date"})),
        ("save_link", json!({"id":1,"title":"Example link"})),
        (
            "propose_memory",
            json!({"scope":"general","type":"note","text":"Use concise replies"}),
        ),
        (
            "ask_user",
            json!({"questions":[{"title":"Example question","options":["A","B"]}]}),
        ),
    ];
    assert_eq!(tools.len(), inputs.len());
    for (name, arguments) in inputs {
        assert!(tools.iter().any(|tool| tool["name"] == name));
        let result = client.call_tool(name, arguments);
        assert_ne!(result["isError"], true, "{name}: {result}");
        let result = result.to_string();
        for secret in [GENERAL, PROJECT, SKIP, "\"memories\"", "\"memory_skips\""] {
            assert!(!result.contains(secret), "{name} exposed {secret}");
        }
    }
    for name in [
        "memories",
        "save_memory",
        "set_memory_enabled",
        "delete_memory",
    ] {
        let result = client.request(
            "tools/call",
            Some(json!({"name":name,"arguments":{"id":1}})),
        );
        assert!(result.get("error").is_some() || result["result"]["isError"] == true);
    }
    assert_eq!(store.memories().unwrap(), entries);
    assert!(client.close_and_wait().success());
}

#[test]
fn read_tools_return_expected_views() {
    let f = Fixture::new();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client.initialize("codex", None);

    let ov = client.call_ok("overview", json!({}));
    assert!(ov["local_date"].is_string());
    assert_eq!(ov["areas"][0]["name"], "Master's");
    assert_eq!(ov["areas"][0]["stages"][0]["name"], "Researching");
    assert_eq!(ov["areas"][0]["fields"][0]["name"], "City");
    let projects = ov["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 2);
    for p in projects {
        assert!(p.get("notes").is_none(), "overview must omit notes");
    }
    let first = projects.iter().find(|p| p["id"] == 1).unwrap();
    assert_eq!(first["name"], "Northwind MSc");
    assert_eq!(first["area"]["name"], "Master's");
    assert_eq!(first["stage"]["name"], "Researching");
    assert_eq!(first["tasks_done"], 0);
    assert_eq!(first["tasks_total"], 1);
    assert_eq!(first["waiting"], "Advisor reply");
    assert_eq!(ov["today"]["starred"][0]["id"], 1);

    let proj = client.call_ok("get_project", json!({ "id": 1 }));
    assert_eq!(proj["name"], "Northwind MSc");
    assert_eq!(proj["notes"], "Check transcript rules.");
    assert_eq!(proj["values"][0]["name"], "City");
    assert_eq!(proj["values"][0]["value"], "Bremen");
    assert_eq!(proj["deadlines"][0]["label"], "Main intake");
    assert_eq!(proj["links"][0]["title"], "Program portal");
    assert_eq!(proj["tasks"][0]["title"], "Draft statement");
    assert_eq!(proj["tasks"][0]["notes"], "Keep under 1000 words");
    assert_eq!(proj["tasks"][0]["note"], "Mention lab focus");
    assert_eq!(proj["tasks"][0]["priority"], "high");
    assert_eq!(proj["tasks"][0]["due"], "2030-03-01");
    assert_eq!(proj["tasks"][0]["done"], false);
    assert_eq!(proj["tasks"][0]["starred"], true);

    let open_tasks = client.call_ok("list_tasks", json!({}));
    assert_eq!(open_tasks["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(
        open_tasks["tasks"][0]["projects"][0]["name"],
        "Northwind MSc"
    );

    let all_tasks = client.call_ok("list_tasks", json!({ "include_done": true }));
    assert_eq!(all_tasks["tasks"].as_array().unwrap().len(), 2);

    let filtered = client.call_ok(
        "list_tasks",
        json!({ "project_id": 2, "include_done": true }),
    );
    assert_eq!(filtered["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(filtered["tasks"][0]["title"], "Pay portal fee");

    let hits = client.call_ok("search", json!({ "query": "bremen" }))["results"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["type"], "project");
    assert_eq!(hits[0]["id"], 1);
    assert_eq!(hits[0]["project_ids"], json!([1]));

    assert!(client.close_and_wait().success());
}

#[test]
fn create_patch_null_handling_and_history_agent_name() {
    let f = Fixture::new();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client.initialize("codex-cli", Some("Codex Desktop"));

    // Create each item type.
    let p = client.call_ok(
        "save_project",
        json!({
            "stage_id": 1,
            "name": "Westfield MSc",
            "notes": "Initial note",
            "waiting": "Transcript",
            "values": [{ "field_id": 1, "value": "Hamburg" }]
        }),
    );
    let pid: Id = p["id"].as_i64().unwrap();
    assert_eq!(p["project"]["name"], "Westfield MSc");
    assert_eq!(p["project"]["values"][0]["value"], "Hamburg");

    let t = client.call_ok(
        "save_task",
        json!({
            "title": "Upload CV",
            "notes": "PDF format",
            "priority": "high",
            "due": "2030-03-10",
            "starred": true,
            "projects": [{ "project_id": pid, "note": "Max 2 pages" }]
        }),
    );
    let tid: Id = t["id"].as_i64().unwrap();
    assert_eq!(t["task"]["title"], "Upload CV");
    assert_eq!(t["task"]["projects"][0]["note"], "Max 2 pages");

    let d = client.call_ok(
        "save_deadline",
        json!({
            "project_id": pid,
            "label": "Early round",
            "date": "2030-05-01",
            "time": "12:00:00",
            "zone": "Europe/Berlin",
            "verified": true
        }),
    );
    let did: Id = d["id"].as_i64().unwrap();
    assert_eq!(d["deadline"]["verified"], true);

    let l = client.call_ok(
        "save_link",
        json!({
            "project_id": pid,
            "title": "Admissions page",
            "url": "https://example.edu/apply"
        }),
    );
    let lid: Id = l["id"].as_i64().unwrap();
    assert_eq!(l["link"]["url"], "https://example.edu/apply");

    // Null and absent arguments leave values unchanged (and produce no history entries).
    let before_count = f.store().history(100, None).unwrap().len();
    let p_noop = client.call_ok(
        "save_project",
        json!({ "id": pid, "name": null, "notes": null, "waiting": null, "values": null }),
    );
    assert_eq!(p_noop["project"]["name"], "Westfield MSc");
    assert_eq!(p_noop["project"]["notes"], "Initial note");
    assert_eq!(p_noop["project"]["waiting"], "Transcript");

    let t_noop = client.call_ok(
        "save_task",
        json!({ "id": tid, "title": null, "notes": null, "priority": null, "due": null, "done": null, "starred": null, "projects": null }),
    );
    assert_eq!(t_noop["task"]["title"], "Upload CV");
    assert_eq!(t_noop["task"]["due"], "2030-03-10");

    let d_noop = client.call_ok(
        "save_deadline",
        json!({ "id": did, "label": null, "date": null, "time": null, "zone": null, "verified": null }),
    );
    assert_eq!(d_noop["deadline"]["date"], "2030-05-01");
    assert_eq!(d_noop["deadline"]["verified"], true);

    let l_noop = client.call_ok(
        "save_link",
        json!({ "id": lid, "title": null, "url": null }),
    );
    assert_eq!(l_noop["link"]["title"], "Admissions page");
    assert_eq!(f.store().history(100, None).unwrap().len(), before_count);

    // Patch & clear values.
    let p_patched = client.call_ok(
        "save_project",
        json!({
            "id": pid,
            "waiting": "",
            "values": [{ "field_id": 1, "value": "" }]
        }),
    );
    assert_eq!(p_patched["project"]["waiting"], "");
    assert!(
        p_patched["project"]["values"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let t_patched = client.call_ok(
        "save_task",
        json!({ "id": tid, "clear_due": true, "done": true }),
    );
    assert_eq!(t_patched["task"]["due"], Value::Null);
    assert_eq!(t_patched["task"]["done"], true);

    let d_moved = client.call_ok(
        "save_deadline",
        json!({ "id": did, "date": "2030-05-15", "clear_time": true }),
    );
    assert_eq!(d_moved["deadline"]["verified"], false);
    assert_eq!(d_moved["deadline"]["time"], Value::Null);
    assert_eq!(d_moved["deadline"]["zone"], Value::Null);

    let l_patched = client.call_ok(
        "save_link",
        json!({ "id": lid, "title": "Official Admissions" }),
    );
    assert_eq!(l_patched["link"]["title"], "Official Admissions");

    // History holds the client's title (or name when title is omitted).
    let history = f.store().history(100, None).unwrap();
    assert!(!history.is_empty());
    assert!(history.iter().all(|c| c.agent == "Codex Desktop"));

    assert!(client.close_and_wait().success());

    // Without title, clientInfo.name is used.
    let mut client2 = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client2.initialize("claude-code", None);
    client2.call_ok("save_link", json!({ "id": lid, "title": "Updated Link" }));
    let latest = f.store().history(1, None).unwrap().pop().unwrap();
    assert_eq!(latest.agent, "claude-code");
    assert!(client2.close_and_wait().success());
}

#[test]
fn errors_never_crash_and_server_recovers() {
    let f = Fixture::new();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client.initialize("tester", None);

    let missing = client.call_err("get_project", json!({ "id": 999 }));
    assert!(
        missing.contains("not found") || missing.contains("Record"),
        "{missing}"
    );

    let unknown_arg = client.call_err("save_project", json!({ "id": 1, "bogus_field": 1 }));
    assert!(unknown_arg.contains("bogus_field"), "{unknown_arg}");

    let bad_url = client.call_err(
        "save_link",
        json!({ "project_id": 1, "title": "Bad", "url": "javascript:alert(1)" }),
    );
    assert!(!bad_url.is_empty());

    // Server still answers normally after all errors.
    let ov = client.call_ok("overview", json!({}));
    assert_eq!(ov["projects"].as_array().unwrap().len(), 2);
    assert!(client.close_and_wait().success());

    // Missing database returns tool error and server still answers subsequent calls.
    let missing_dir = tempfile::tempdir().unwrap();
    let missing_db = missing_dir.path().join("does-not-exist.db");
    let mut client = McpClient::spawn(Some(&missing_db), missing_dir.path());
    client.initialize("tester", None);

    let err = client.call_err("overview", json!({}));
    assert!(err.contains("no database") || err.contains("PIMP"), "{err}");
    assert!(
        !missing_db.exists(),
        "server must never create the database"
    );

    // Still answers tools/list and later calls even after DB error.
    let tools_resp = client.request("tools/list", None);
    assert!(tools_resp["result"]["tools"].is_array());
    drop(Store::open(&missing_db).unwrap());
    let ov = client.call_ok("overview", json!({}));
    assert_eq!(ov["areas"].as_array().unwrap().len(), 0);

    assert!(client.close_and_wait().success());
}

#[test]
fn turkish_search_matches_across_item_types() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("pimp.db");
    let mut store = Store::open(&db_path).unwrap();
    let now = fixed_now();

    store
        .apply(
            CreateArea {
                name: "Başvurular".into(),
                stages: vec![NewStage {
                    name: "Açık".into(),
                    closed: false,
                }],
            },
            now,
            None,
        )
        .unwrap();
    store
        .apply(
            SaveField {
                id: None,
                area_id: 1,
                name: "Şehir".into(),
                colored: false,
            },
            now,
            None,
        )
        .unwrap();
    store
        .apply(
            SaveProject {
                id: None,
                area_id: 1,
                stage_id: 1,
                name: "İstanbul Bilgisayar".into(),
                values: vec![FieldValue {
                    field_id: 1,
                    value: "Muğla".into(),
                }],
                notes: "Öğrenci belgesi gerekli".into(),
                waiting: String::new(),
            },
            now,
            None,
        )
        .unwrap();
    store
        .apply(
            SaveTask {
                id: None,
                title: "Işıklandırma yazısı".into(),
                notes: "Çağrı mektubu".into(),
                priority: Priority::Normal,
                due: None,
                projects: vec![TaskLink {
                    project_id: 1,
                    note: String::new(),
                }],
            },
            now,
            None,
        )
        .unwrap();
    store
        .apply(
            SaveDeadline {
                id: None,
                project_id: 1,
                label: "Şubat Sonu".into(),
                date: NaiveDate::from_ymd_opt(2030, 5, 1).unwrap(),
                time: None,
                zone: None,
                verified: false,
            },
            now,
            None,
        )
        .unwrap();
    store
        .apply(
            SaveLink {
                id: None,
                project_id: 1,
                title: "Üniversite Sayfası".into(),
                url: "https://example.org".into(),
            },
            now,
            None,
        )
        .unwrap();

    let mut client = McpClient::spawn(Some(&db_path), dir.path());
    client.initialize("tester", None);

    for (query, expected_type) in [
        ("istanbul", "project"),
        ("ISTANBUL", "project"),
        ("mugla", "project"),
        ("ogrenci", "project"),
        ("isiklandirma", "task"),
        ("ISIKLANDIRMA", "task"),
        ("cagri", "task"),
        ("subat", "deadline"),
        ("universite", "link"),
        ("sayfasi", "link"),
    ] {
        let hits = client.call_ok("search", json!({ "query": query }))["results"]
            .as_array()
            .unwrap()
            .clone();
        assert!(
            hits.iter().any(|h| h["type"] == expected_type),
            "query {query:?} missed {expected_type}: {hits:?}"
        );
    }

    assert!(client.close_and_wait().success());
}

#[cfg(target_os = "linux")]
#[test]
fn uses_xdg_data_home_and_exits_cleanly_on_immediate_eof() {
    let dir = tempfile::tempdir().unwrap();
    let app_dir = dir.path().join("dev.amos.pimp");
    std::fs::create_dir_all(&app_dir).unwrap();
    let db_path = app_dir.join("pimp.db");
    drop(Store::open(&db_path).unwrap());

    let mut client = McpClient::spawn(None, dir.path());
    client.initialize("tester", None);
    let ov = client.call_ok("overview", json!({}));
    assert!(ov["areas"].is_array());
    assert!(client.close_and_wait().success());

    // Closing stdin before initialize also exits cleanly with no stray stdout.
    let eof_client = McpClient::spawn(Some(&db_path), dir.path());
    assert!(eof_client.close_and_wait().success());
}

#[cfg(target_os = "macos")]
#[test]
fn uses_application_support_under_home() {
    let f = Fixture::new();
    let app_dir = f
        .dir
        .path()
        .join("Library/Application Support/dev.amos.pimp");
    std::fs::create_dir_all(&app_dir).unwrap();
    std::fs::rename(&f.db_path, app_dir.join("pimp.db")).unwrap();
    let mut client = McpClient::spawn(None, f.dir.path());
    client.initialize("tester", None);
    let output = client.call_ok("overview", json!({}));
    assert_eq!(output["projects"].as_array().unwrap().len(), 2);
    assert!(client.close_and_wait().success());
}

#[test]
fn a_client_that_skips_initialize_is_named_from_its_requests() {
    let f = Fixture::new();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": {
            "name": "claude-code", "title": "Claude Code", "version": "1.0.0"
        },
        "io.modelcontextprotocol/clientCapabilities": {}
    });
    let found = client.request("server/discover", Some(json!({ "_meta": meta })));
    assert!(found.get("error").is_none(), "{found}");
    let saved = client.request(
        "tools/call",
        Some(json!({
            "name": "save_project",
            "arguments": { "id": 1, "notes": "Changed" },
            "_meta": meta
        })),
    );
    assert_eq!(saved["result"]["structuredContent"]["id"], 1, "{saved}");
    let change = f.store().history(1, None).unwrap().pop().unwrap();
    assert_eq!(change.agent, "Claude Code");
    assert!(client.close_and_wait().success());
}

#[test]
fn writes_require_a_successful_read_after_restore() {
    let f = Fixture::new();
    let day = fixed_now().date_naive();
    f.store().backup_daily(&f.db_path, day).unwrap();
    let mut reader = McpClient::spawn(Some(&f.db_path), f.dir.path());
    let mut writer = McpClient::spawn(Some(&f.db_path), f.dir.path());
    let mut failed_writer = McpClient::spawn(Some(&f.db_path), f.dir.path());
    for client in [&mut reader, &mut writer, &mut failed_writer] {
        client.initialize("tester", None);
    }
    reader.call_ok("overview", json!({}));
    writer.call_ok("save_project", json!({"stage_id":1,"name":"First write"}));
    failed_writer.call_err("save_project", json!({"id":999,"name":"Missing"}));
    drop(backup::restore(&f.db_path, day, fixed_now()).unwrap());
    for client in [&mut reader, &mut writer] {
        let patch = json!({"id":1,"notes":"Updated"});
        for _ in 0..2 {
            let error = client.call_err("save_project", patch.clone());
            assert!(error.contains("restored") && error.contains("Read it again"));
            client.call_err("get_project", json!({"id":999}));
        }
        assert!(f.store().history(10, None).unwrap().is_empty());
    }
    reader.call_ok("get_project", json!({"id":1}));
    reader.call_ok("save_project", json!({"id":1,"notes":"Updated"}));
    failed_writer.call_ok(
        "save_project",
        json!({"id":2,"notes":"First successful write"}),
    );
    for client in [reader, writer, failed_writer] {
        assert!(client.close_and_wait().success());
    }
}

#[test]
fn a_cancelled_call_waiting_for_restore_cannot_write() {
    let f = Fixture::new();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client.initialize("tester", None);
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(f.db_path.with_extension("db.lock"))
        .unwrap();
    lock.lock().unwrap();
    // Use an id outside the request helper's sequence.
    client.send(&json!({
        "jsonrpc":"2.0","id":42,"method":"tools/call",
        "params":{"name":"save_project","arguments":{"stage_id":1,"name":"Cancelled"}},
    }));
    assert!(client.request("ping", None)["result"].is_object());
    thread::sleep(Duration::from_millis(100));
    client.send(&json!({
        "jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":42}
    }));
    assert!(client.request("ping", None)["result"].is_object());
    drop(lock);
    client.call_ok("overview", json!({}));
    assert!(client.close_and_wait().success());
    assert!(f.store().history(1, None).unwrap().is_empty());
}

#[test]
fn a_committed_write_reports_success_even_when_the_snapshot_fails() {
    let f = Fixture::new();
    let db = rusqlite::Connection::open(&f.db_path).unwrap();
    db.execute("UPDATE tasks SET priority='unknown' WHERE id=1", [])
        .unwrap();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client.initialize("tester", None);
    let output = client.call_ok("save_project", json!({"stage_id":1,"name":"Saved"}));
    assert_eq!(output["id"], 3);
    let message = output["message"].as_str().unwrap();
    assert!(
        message.contains("saved")
            && message.contains("Do not repeat")
            && message.contains("display")
    );
    let entries = f.store().history(5, None).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].item_id, 3);
    assert!(client.close_and_wait().success());
}

#[test]
fn mcp_takes_a_daily_backup_on_read_or_before_the_first_write() {
    for read_first in [false, true] {
        let f = Fixture::new();
        let mut writer = McpClient::spawn(Some(&f.db_path), f.dir.path());
        writer.initialize("tester", None);
        if read_first {
            let mut reader = McpClient::spawn(Some(&f.db_path), f.dir.path());
            reader.initialize("tester", None);
            thread::scope(|scope| {
                let other = scope.spawn(|| reader.call_ok("overview", json!({})));
                writer.call_ok("overview", json!({}));
                other.join().unwrap();
            });
            assert!(reader.close_and_wait().success());
            assert_eq!(
                DailyBackups::default()
                    .status(&f.db_path)
                    .unwrap()
                    .backups
                    .len(),
                1
            );
        }
        writer.call_ok("save_project", json!({"stage_id":1,"name":"Added today"}));
        let backups = DailyBackups::default().status(&f.db_path).unwrap().backups;
        assert_eq!(backups.len(), 1);
        let path = f
            .dir
            .path()
            .join("backups")
            .join(format!("pimp-{}.db", backups[0].day));
        let backup = rusqlite::Connection::open(path).unwrap();
        let projects: i64 = backup
            .query_row("SELECT count(*) FROM projects", [], |r| r.get(0))
            .unwrap();
        assert_eq!(projects, 2);
        assert!(writer.close_and_wait().success());
    }
}

#[test]
fn a_failed_daily_backup_does_not_block_mcp() {
    let f = Fixture::new();
    std::fs::write(f.dir.path().join("backups"), "Blocked").unwrap();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client.initialize("tester", None);
    client.call_ok("overview", json!({}));
    client.call_ok("save_project", json!({"stage_id":1,"name":"Added today"}));
    assert!(client.close_and_wait().success());
}

#[cfg(target_os = "linux")]
#[test]
fn a_relative_xdg_data_home_is_ignored() {
    let f = Fixture::new();
    let app_dir = f.dir.path().join(".local/share/dev.amos.pimp");
    std::fs::create_dir_all(&app_dir).unwrap();
    std::fs::rename(&f.db_path, app_dir.join("pimp.db")).unwrap();
    let decoy = f.dir.path().join("relative/dev.amos.pimp");
    std::fs::create_dir_all(&decoy).unwrap();
    drop(Store::open(decoy.join("pimp.db")).unwrap());
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_pimp-mcp"));
    cmd.current_dir(f.dir.path())
        .env("XDG_DATA_HOME", "relative")
        .env("HOME", f.dir.path());
    let mut client = McpClient::spawn_command(cmd);
    client.initialize("tester", None);
    let output = client.call_ok("overview", json!({}));
    assert_eq!(output["projects"].as_array().unwrap().len(), 2);
    assert!(client.close_and_wait().success());
}

#[test]
fn tracked_mcp_writes_attach_only_the_committed_history_row() {
    const TURN: &str = "1234567890abcdef1234567890abcdef";
    let fixture = Fixture::new();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_pimp-mcp"));
    cmd.arg("--db")
        .arg(&fixture.db_path)
        .args(["--chat-turn", TURN]);
    let mut chat = McpClient::spawn_command(cmd);
    let mut external = McpClient::spawn(Some(&fixture.db_path), fixture.dir.path());
    chat.initialize("same-assistant", None);
    external.initialize("same-assistant", None);
    external.call_ok("save_project", json!({"id": 1, "name": "External edit"}));
    chat.call_ok("save_project", json!({"id": 2, "name": "Chat edit"}));
    let agent = pimp_core::agent::AgentStore::open(&fixture.db_path).unwrap();
    let ids = agent
        .turn_change_ids(agent.application_id().unwrap(), TURN)
        .unwrap();
    assert_eq!(ids, [2]);
    assert_eq!(fixture.store().changes(&ids).unwrap()[0].title, "Chat edit");
}

#[test]
fn area_ids_are_ready_for_projects_and_duplicate_names_are_reported() {
    let f = Fixture::new();
    let mut client = McpClient::spawn(Some(&f.db_path), f.dir.path());
    client.initialize("claude", Some("Claude Code"));
    let input = json!({"name":"Işık","stages":[{"name":"Open"},{"name":"Finished","closed":true}],"fields":["Lab"]});
    let area = client.call_ok("create_area", input.clone());
    assert_eq!(area["stages"][0]["closed"], false);
    assert_eq!(area["stages"][1]["closed"], true);
    let project = client.call_ok(
        "save_project",
        json!({"name":"Test","stage_id":area["stages"][0]["id"],
        "values":[{"field_id":area["fields"][0]["id"],"value":"Blue"}]}),
    );
    assert_eq!(project["project"]["area"]["id"], area["id"]);
    assert_eq!(project["project"]["values"][0]["name"], "Lab");
    assert!(
        client
            .call_err(
                "create_area",
                json!({"name":"isik","stages":[{"name":"A"}]})
            )
            .contains("Işık")
    );
    client.call_ok(
        "create_area",
        json!({"name":"Other","stages":[{"name":"First"}]}),
    );
}

#[test]
fn only_chat_can_ask_questions_even_without_a_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("absent.db");
    let mut external = McpClient::spawn(Some(&path), dir.path());
    assert!(
        !external
            .initialize("external", None)
            .to_string()
            .contains("ask_user")
    );
    assert!(
        !external
            .request("tools/list", None)
            .to_string()
            .contains("propose_memory")
    );
    let proposal = json!({"scope":"project","type":"decision","text":"Use metric units","date":"2030-04-02","replaces":8});
    let result = external.request(
        "tools/call",
        Some(json!({"name":"propose_memory","arguments":proposal})),
    );
    assert!(result.get("error").is_some() || result["result"]["isError"] == true);
    let question = json!({"title":"Date", "options":["March","April"]});
    let input = json!({"questions":[question]});
    let result = external.request(
        "tools/call",
        Some(json!({"name":"ask_user","arguments":input})),
    );
    assert!(result.get("error").is_some() || result["result"]["isError"] == true);
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_pimp-mcp"));
    cmd.arg("--db")
        .arg(&path)
        .args(["--chat-turn", "1234567890abcdef1234567890abcdef"]);
    let mut chat = McpClient::spawn_command(cmd);
    chat.initialize("chat", None);
    assert!(
        chat.call_tool("propose_memory", proposal)
            .to_string()
            .contains("may still decline")
    );
    chat.call_err(
        "propose_memory",
        json!({"scope":"general","type":"decision","text":"Missing date"}),
    );
    assert!(!path.exists());
    assert!(
        chat.request("tools/list", None)["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "ask_user")
    );
    assert!(
        chat.call_tool("ask_user", input)["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("End the turn")
    );
    for bad in [
        json!([]),
        json!(vec![question.clone(); 5]),
        json!([{"title":" ","options":["A","B"]}]),
        json!([{"title":"ü".repeat(201),"options":["A","B"]}]),
        json!([{"title":"A","options":["A","B".repeat(81)]}]),
        json!([{"title":"A","options":["A"," A "]}]),
        json!([{"title":"A","options":["A"," "]}]),
        json!([{"title":"A","options":["A"]}]),
        json!([{"title":"A","options":["A","B","C","D","E","F"]}]),
    ] {
        chat.call_err("ask_user", json!({"questions":bad}));
    }
    chat.call_ok("ask_user",json!({"questions":vec![json!({"title":"Ş".repeat(200),"options":["ü".repeat(80),"B","C","D","E"],"multiple":true});4]}));
    assert!(!path.exists());
}

#[test]
fn questions_close_only_this_turn_to_writes() {
    let f = Fixture::new();
    let start = |turn: &str| {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_pimp-mcp"));
        cmd.arg("--db").arg(&f.db_path).args(["--chat-turn", turn]);
        let mut chat = McpClient::spawn_command(cmd);
        chat.initialize("chat", None);
        chat
    };
    let mut chat = start(&"a".repeat(32));
    chat.call_err("ask_user", json!({"questions":[]}));
    chat.call_ok("save_project", json!({"id":1,"name":"Before"}));
    chat.call_ok(
        "ask_user",
        json!({"questions":[{"title":"When?", "options":["May","June"]}]}),
    );
    for id in 100..104 {
        chat.send(&json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
            "params":{"name":"save_project","arguments":{"id":1,"name":format!("Late {id}")}}}));
    }
    for _ in 0..4 {
        let result = chat.recv_with_timeout().unwrap();
        assert_eq!(result["result"]["isError"], true);
        assert!(result.to_string().contains("answer first"));
    }
    assert_eq!(f.store().history(10, None).unwrap().len(), 1);
    chat.call_ok("overview", json!({}));
    start(&"b".repeat(32)).call_ok("save_project", json!({"id":1,"name":"Next"}));
}
