use super::*;
use std::{
    cell::RefCell,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::DirBuilderExt,
    path::Path,
    sync::mpsc,
    thread,
};

const KEY: &str = "fictional-secret-for-local-http";
thread_local! {
    static CONNECTION: RefCell<Option<(String, Option<String>)>> = const { RefCell::new(None) };
}

pub(super) fn connection_override() -> Option<(String, Option<String>)> {
    CONNECTION.with(|value| value.borrow().clone())
}

struct Server {
    listener: TcpListener,
    base: String,
}

impl Server {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        CONNECTION.with(|value| *value.borrow_mut() = Some((base.clone(), Some(KEY.into()))));
        listener.set_nonblocking(true).unwrap();
        Self { listener, base }
    }

    fn accept(&self, provider: Provider, endpoint: &str) -> (TcpStream, Value) {
        let start = Instant::now();
        let mut stream = loop {
            match self.listener.accept() {
                Ok((stream, _)) => break stream,
                Err(e)
                    if e.kind() == io::ErrorKind::WouldBlock
                        && start.elapsed() < Duration::from_secs(8) =>
                {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(e) => panic!("HTTP accept failed. {e}"),
            }
        };
        // On macOS an accepted connection inherits the listener's nonblocking mode.
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        let mut reader = BufReader::new(&mut stream);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut headers).unwrap() > 0);
        }
        let verb = if endpoint == "models" { "GET" } else { "POST" };
        assert!(headers.starts_with(&format!("{verb} /v1/{endpoint} ")));
        match provider {
            Provider::OpenAi => assert!(headers.contains(&format!("authorization: Bearer {KEY}"))),
            Provider::Anthropic => {
                assert!(headers.contains(&format!("x-api-key: {KEY}")));
                assert!(headers.contains("anthropic-version: 2026-10-21"));
                if verb == "POST" {
                    assert!(
                        headers.contains("compact-2026-01-12,thinking-binding-controls-2026-08-01")
                    );
                }
            }
        }
        let size = headers
            .lines()
            .find_map(|line| line.strip_prefix("content-length: "))
            .map_or(0, |size| size.parse().unwrap());
        let mut body = vec![0; size];
        reader.read_exact(&mut body).unwrap();
        let value = if size == 0 {
            Value::Null
        } else {
            serde_json::from_slice(&body).unwrap()
        };
        assert!(!value.to_string().contains(KEY));
        (stream, value)
    }
}

fn chat(root: &Path) -> Conversations {
    let programs = Programs {
        work: root.join("work"),
        mcp: root.join("mcp"),
        database: root.join("fixture/db"),
        codex: "/missing-codex".into(),
        claude: "/missing-claude".into(),
    };
    if !programs.work.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&programs.work)
            .unwrap();
        let fixture = programs.database.parent().unwrap();
        fs::create_dir(fixture).unwrap();
        pimp_core::Store::open(&programs.database).unwrap();
        fs::write(fixture.join("description"), "Read fictional data").unwrap();
        // A freshly written program can be "busy" while a parallel test forks.
        let program = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/mcp.py");
        std::os::unix::fs::symlink(program, &programs.mcp).unwrap();
    }
    Conversations::new(root.join("chats"), programs).unwrap()
}

fn backend(provider: Provider) -> Backend {
    match provider {
        Provider::OpenAi => Backend::OpenAiApi,
        Provider::Anthropic => Backend::AnthropicApi,
    }
}

fn input(provider: Provider, body: &Value) -> &[Value] {
    body[if provider == Provider::OpenAi {
        "input"
    } else {
        "messages"
    }]
    .as_array()
    .unwrap()
}

fn response(mut stream: TcpStream, status: u16, extra: &str, body: &str) {
    write!(
        stream,
        "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n{body}",
        body.len()
    )
    .unwrap();
}

fn events(events: Vec<Value>) -> String {
    events
        .iter()
        .map(|event| {
            format!(
                "event: {}\r\ndata: {}\r\n\r\n",
                event["type"].as_str().unwrap(),
                event
            )
        })
        .collect()
}

fn text(text: &str) -> Value {
    json!({"type":"text","text":text,"citations":null})
}

fn openai_text(text: &str, annotations: Value) -> Value {
    json!({"type":"message","id":"msg_reply","role":"assistant","phase":"final_answer","status":"completed",
        "content":[{"type":"output_text","text":text,"annotations":annotations}]})
}

fn call(provider: Provider, id: &str, name: &str) -> Value {
    match provider {
        Provider::OpenAi => {
            json!({"type":"function_call","call_id":id,"name":name,"arguments":"{}","status":"completed"})
        }
        Provider::Anthropic => json!({"type":"tool_use","id":id,"name":name,"input":{}}),
    }
}

fn reply(provider: Provider, stop: &str, blocks: Vec<Value>) -> String {
    match provider {
        Provider::OpenAi => events(vec![json!({
            "type": if stop == "max_tokens" {"response.incomplete"} else {"response.completed"},
            "response":{"output":blocks,"model":"fixture-model"}
        })]),
        Provider::Anthropic => {
            let mut sequence = vec![
                json!({"type":"message_start","message":{"model":"fixture-model","content":[]}}),
            ];
            for (i, block) in blocks.iter().enumerate() {
                sequence
                    .push(json!({"type":"content_block_start","index":i,"content_block":block}));
                sequence.push(json!({"type":"content_block_stop","index":i}));
            }
            sequence.push(json!({"type":"message_delta","delta":{"stop_reason":stop}}));
            sequence.push(json!({"type":"message_stop"}));
            events(sequence)
        }
    }
}

fn answer(provider: Provider, message: &str) -> String {
    let block = match provider {
        Provider::OpenAi => openai_text(message, json!([])),
        Provider::Anthropic => text(message),
    };
    reply(provider, "end_turn", vec![block])
}

fn send(
    chat: &Conversations,
    id: Uuid,
    provider: Provider,
    model: &str,
    event: impl FnMut(Event),
    cancel: &AtomicBool,
) -> Conversation {
    chat.send(
        id,
        backend(provider),
        model,
        "Fictional question",
        ProjectChoice::Keep,
        &[],
        event,
        cancel,
    )
    .unwrap()
}

fn last(conversation: &Conversation) -> &Message {
    conversation.messages.last().unwrap()
}

#[test]
fn tools_search_and_byte_identical_reopen() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        let raw = match provider {
            Provider::OpenAi => vec![
                json!({"type":"reasoning","encrypted_content":"opaque","id":"rs_1","summary":[]}),
                openai_text("Working.", json!([])),
                call(provider, "call_1", "read"),
                call(provider, "call_2", "write"),
            ],
            Provider::Anthropic => vec![
                json!({"type":"thinking","thinking":"opaque thought","signature":"opaque-signature"}),
                text("Working."),
                call(provider, "call_1", "read"),
                call(provider, "call_2", "write"),
            ],
        };
        thread::scope(|scope| {
            let server = &server;
            let raw = &raw;
            scope.spawn(move || {
                let (stream, first) = server.accept(provider, provider.endpoint());
                assert_eq!(first["model"], provider.model(""));
                assert_eq!(first["tools"][0]["name"], "read");
                assert_eq!(first["tools"][1]["name"], "write");
                assert!(input(provider, &first)[0]["content"].as_str().unwrap().contains("Local date:"));
                assert!(input(provider, &first)[0]["content"].as_str().unwrap().contains("General (no project)"));
                if provider == Provider::OpenAi {
                    assert_eq!(first["store"], false);
                    assert_eq!(first["include"], json!(["reasoning.encrypted_content"]));
                    assert_eq!(first["reasoning"]["effort"], "medium");
                    assert_eq!(first["tools"][0]["strict"], false);
                } else {
                    assert_eq!(first["thinking"]["block_binding"]["prefix_mismatch_behavior"], "drop_block");
                    assert_eq!(first["output_config"]["effort"], "medium");
                    assert_eq!(first["tools"][2]["allowed_callers"], json!(["direct"]));
                    assert_eq!(first["tools"][2]["max_uses"], 8);
                }
                response(stream, 200, "", &reply(provider, "tool_use", raw.clone()));
                let (stream, second) = server.accept(provider, provider.endpoint());
                let items = input(provider, &second);
                let results: Vec<_> = if provider == Provider::OpenAi {
                    assert_eq!(&items[1..5], raw);
                    items[5..].iter().map(|r| &r["output"]).collect()
                } else {
                    assert_eq!(items[1]["content"], json!(raw));
                    items[2]["content"].as_array().unwrap().iter().map(|r| &r["content"]).collect()
                };
                assert_eq!(results.len(), 2);
                for (i, result) in results.iter().enumerate() {
                    let content: Value = serde_json::from_str(result.as_str().unwrap()).unwrap();
                    assert_eq!(content["structuredContent"]["calls"], i + 1);
                    assert_eq!(content["isError"], false);
                }
                let final_items = match provider {
                    Provider::OpenAi => vec![
                        json!({"type":"web_search_call","id":"ws_1","status":"completed"}),
                        openai_text("Örnek bilgi.", json!([
                            {"type":"url_citation","end_index":11,"url":"https://example.test/a(b)","title":"Example](evil)"},
                            {"type":"url_citation","end_index":11,"url":"javascript:alert(1)","title":"Bad"}
                        ])),
                    ],
                    Provider::Anthropic => vec![
                        json!({"type":"server_tool_use","id":"srvtoolu_1","name":"web_search","input":{"query":"orchid"}}),
                        json!({"type":"web_search_tool_result","tool_use_id":"srvtoolu_1","content":[{"type":"web_search_result","encrypted_content":"opaque-result","url":"https://example.test"}]}),
                        json!({"type":"text","text":"Örnek bilgi.","citations":[{"type":"web_search_result_location","encrypted_index":"opaque-citation","url":"https://example.test/a(b)","title":"Example](evil)"}]}),
                        json!({"type":"future_block","data":{"opaque":true}}),
                    ],
                };
                response(stream, 200, "", &reply(provider, "end_turn", final_items.clone()));
                let (stream, third) = server.accept(provider, provider.endpoint());
                let replay = input(provider, &third);
                let earlier: Vec<_> = if provider == Provider::OpenAi {
                    final_items
                } else {
                    vec![json!({"role":"assistant","content":final_items})]
                };
                let boundary = items.len();
                assert_eq!(serde_json::to_vec(items).unwrap(), serde_json::to_vec(&replay[..boundary]).unwrap());
                assert_eq!(&replay[boundary..replay.len() - 1], earlier);
                assert!(replay.last().unwrap()["content"].as_str().unwrap()
                    .contains("Chat project (replaces any project given earlier in this conversation): General (no project)\n"));
                response(stream, 200, "", &answer(provider, "Reopened."));
            });
            let mut rendered = String::new();
            let saved = send(
                &conversations,
                id,
                provider,
                "",
                |event| match event {
                    Event::Text(text) => rendered.push_str(&text),
                    Event::TextReplaced(text, ..) => rendered = text,
                    _ => {}
                },
                &NEVER,
            );
            assert_eq!(last(&saved).error, None);
            assert_eq!(last(&saved).model.as_deref(), Some("fixture-model"));
            assert_eq!(last(&saved).steps.len(), 3);
            assert_eq!(last(&saved).text, rendered);
            {
                assert!(
                    rendered.contains("[Example\\]\\(evil\\)](<https://example.test/a%28b%29>)")
                );
                assert!(!rendered.contains("javascript:"));
            }
            let public = serde_json::to_string(&saved).unwrap();
            for private in ["opaque", "pending", "claude_dir", "sessions"] {
                assert!(!public.contains(private));
            }
            let reopened = chat(root.path());
            assert_eq!(reopened.open(id).unwrap().messages.len(), 2);
            assert_eq!(
                last(
                    &reopened
                        .send(
                            id,
                            backend(provider),
                            "",
                            "Fictional follow-up.",
                            ProjectChoice::General,
                            &[],
                            |_| {},
                            &NEVER
                        )
                        .unwrap()
                )
                .text,
                "Reopened."
            );
            assert!(reopened.delete(id).unwrap().remaining_programs.is_empty());
        });
    }
}

#[test]
fn cancelled_stream_and_stalled_headers_resume() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        for stalled in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let conversations = chat(root.path());
            let id = conversations.create().unwrap().id;
            let server = Server::new();
            let cancel = AtomicBool::new(false);
            let (connected, ready) = mpsc::channel();
            let (released, release) = mpsc::channel();
            thread::scope(|scope| {
                let server = &server;
                scope.spawn(move || {
                    let (mut stream, first) = server.accept(provider, provider.endpoint());
                    if !stalled {
                        write!(stream, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n").unwrap();
                        let deltas = match provider {
                            Provider::OpenAi => vec![json!({"type":"response.output_text.delta","delta":"Visible fragment"})],
                            Provider::Anthropic => vec![
                                json!({"type":"message_start","message":{}}),
                                json!({"type":"content_block_start","index":0,"content_block":text("")}),
                                json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Visible fragment"}}),
                            ],
                        };
                        stream.write_all(events(deltas).as_bytes()).unwrap();
                    }
                    connected.send(()).unwrap();
                    release.recv_timeout(Duration::from_secs(8)).unwrap();
                    drop(stream);
                    let (stream, second) = server.accept(provider, provider.endpoint());
                    let replay = input(provider, &second);
                    assert_eq!(replay.len(), 2);
                    assert_eq!(replay[0], input(provider, &first)[0]);
                    let user = replay[1]["content"].as_str().unwrap();
                    assert!(user.contains("ended unfinished (cancelled); do not continue it unless the user asks again"));
                    assert_eq!(user.contains("Quoted partial reply shown to the user"), !stalled);
                    assert_eq!(user.contains("Visible fragment"), !stalled);
                    response(stream, 200, "", &answer(provider, "Resumed."));
                });
                let cancel_ref = &cancel;
                scope.spawn(move || {
                    ready.recv_timeout(Duration::from_secs(8)).unwrap();
                    if stalled {
                        cancel_ref.store(true, Ordering::Relaxed);
                    }
                });
                let start = Instant::now();
                let saved = send(
                    &conversations,
                    id,
                    provider,
                    "",
                    |event| {
                        if let Event::Text(_) = event {
                            cancel.store(true, Ordering::Relaxed);
                        }
                    },
                    &cancel,
                );
                released.send(()).unwrap();
                assert!(start.elapsed() < Duration::from_secs(2));
                assert_eq!(last(&saved).error, Some(Failure::Cancelled));
                let saved = send(&chat(root.path()), id, provider, "", |_| {}, &NEVER);
                assert_eq!(last(&saved).text, "Resumed.");
            });
        }
    }
}

#[test]
fn crash_between_two_tool_results() {
    const CHILD: &str = "PIMP_CHAT_CRASH_FIXTURE";
    if let Ok(fixture) = std::env::var(CHILD) {
        let (root, base, id, provider): (String, String, Uuid, Provider) =
            serde_json::from_str(&fixture).unwrap();
        CONNECTION.with(|value| *value.borrow_mut() = Some((base, Some(KEY.into()))));
        let root = Path::new(&root);
        let marker = root.join("fixture/calls");
        thread::spawn(move || {
            while !fs::read_to_string(&marker).is_ok_and(|text| text.ends_with("write\n")) {
                thread::sleep(Duration::from_millis(5));
            }
            std::process::exit(77);
        });
        send(&chat(root), id, provider, "", |_| {}, &NEVER);
        panic!("expected to crash before the second result");
    }

    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        fs::write(root.path().join("fixture/stall-write"), "").unwrap();
        let server = Server::new();
        let mut process = crate::process::with_process_spawn_lock(|| {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "api::tests::crash_between_two_tool_results"])
                .env(
                    CHILD,
                    json!([root.path(), server.base, id, provider]).to_string(),
                )
                .spawn()
        })
        .unwrap();
        let (stream, _) = server.accept(provider, provider.endpoint());
        response(
            stream,
            200,
            "",
            &reply(
                provider,
                "tool_use",
                vec![
                    call(provider, "call_1", "read"),
                    call(provider, "call_2", "write"),
                ],
            ),
        );
        assert_eq!(process.wait().unwrap().code(), Some(77));
        assert_eq!(
            last(&conversations.open(id).unwrap()).error,
            Some(Failure::Interrupted)
        );
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, request) = server.accept(provider, provider.endpoint());
                let items = input(provider, &request);
                let replay = if provider == Provider::OpenAi {
                    assert!(
                        items[3]["output"]
                            .as_str()
                            .unwrap()
                            .contains("fictional data")
                    );
                    &items[4]["output"]
                } else {
                    assert_eq!(items[2]["content"][0]["is_error"], false);
                    assert_eq!(items[2]["content"][1]["is_error"], true);
                    &items[2]["content"][1]["content"]
                };
                assert!(replay.as_str().unwrap().contains(INTERRUPTED));
                assert!(items.last().unwrap()["content"].as_str().unwrap().contains(
                    "ended unfinished (interrupted); do not continue it unless the user asks again"
                ));
                response(stream, 200, "", &answer(provider, "Recovered."));
            });
            assert_eq!(
                last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).error,
                None
            );
        });
        assert_eq!(
            fs::read_to_string(root.path().join("fixture/calls")).unwrap(),
            "read\nwrite\n"
        );
    }
}

#[test]
fn compaction_and_configuration_changes() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = server.accept(provider, provider.endpoint());
                let compact = match provider {
                    Provider::OpenAi => {
                        json!({"type":"compaction","encrypted_content":"private-summary"})
                    }
                    Provider::Anthropic => json!({"type":"compaction","content":"private-summary"}),
                };
                let visible = match provider {
                    Provider::OpenAi => openai_text("Compacted.", json!([])),
                    Provider::Anthropic => text("Compacted."),
                };
                response(
                    stream,
                    200,
                    "",
                    &reply(provider, "end_turn", vec![compact.clone(), visible.clone()]),
                );
                let (stream, second) = server.accept(provider, provider.endpoint());
                let items = input(provider, &second);
                if provider == Provider::OpenAi {
                    assert_eq!(items, &[compact, visible, items[2].clone()]);
                } else {
                    assert_eq!(items.len(), 2);
                    assert_eq!(items[0]["content"], json!([compact, visible]));
                }
                response(stream, 200, "", &answer(provider, "Before changes."));
                for (model, description) in [
                    ("", "Changed tool description"),
                    ("another-model", "Changed tool description"),
                ] {
                    let (stream, request) = server.accept(provider, provider.endpoint());
                    let items = input(provider, &request);
                    assert_eq!(items.len(), 1);
                    assert!(
                        items[0]["content"]
                            .as_str()
                            .unwrap()
                            .contains("Quoted history")
                    );
                    assert_eq!(request["model"], provider.model(model));
                    assert_eq!(request["tools"][0]["description"], description);
                    response(stream, 200, "", &answer(provider, "New session."));
                }
            });
            let mut compacted = false;
            let c = send(
                &conversations,
                id,
                provider,
                "",
                |event| {
                    compacted |= matches!(event, Event::Notice(Notice::Compacted));
                },
                &NEVER,
            );
            assert!(compacted);
            assert_eq!(last(&c).text, "Compacted.");
            assert!(
                !serde_json::to_string(&c)
                    .unwrap()
                    .contains("private-summary")
            );
            assert_eq!(
                last(&conversations.open(id).unwrap()).notices,
                [Notice::Compacted]
            );
            assert_eq!(
                last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).error,
                None
            );
            fs::write(
                root.path().join("fixture/description"),
                "Changed tool description",
            )
            .unwrap();
            for model in ["", "another-model"] {
                let mut reset = false;
                let c = send(
                    &conversations,
                    id,
                    provider,
                    model,
                    |event| {
                        reset |= matches!(event, Event::Notice(Notice::ApiSessionRestarted));
                    },
                    &NEVER,
                );
                assert!(reset);
                assert_eq!(last(&c).error, None);
            }
        });
    }
}

#[test]
fn status_retry_failed_turn_and_safe_errors() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = server.accept(provider, "models");
                response(stream, 401, "", &json!({"error":{"message":KEY}}).to_string());
                let (stream, _) = server.accept(provider, "models");
                response(stream, 200, "", r#"{"data":[]}"#);
                let (stream, failed) = server.accept(provider, provider.endpoint());
                let (status, error) = match provider {
                    Provider::OpenAi => (429, json!({"code":"insufficient_quota","message":KEY})),
                    Provider::Anthropic => (400, json!({"type":"invalid_request_error","message":format!("Your credit balance is too low. {KEY}")})),
                };
                response(stream, status, "", &json!({"error":error}).to_string());
                let (stream, retry) = server.accept(provider, provider.endpoint());
                assert_eq!(input(provider, &retry).len(), 2);
                assert_eq!(input(provider, &failed)[0], input(provider, &retry)[0]);
                assert!(input(provider, &retry)[1]["content"].as_str().unwrap().contains("ended unfinished (no_credit); do not continue it unless the user asks again"));
                response(stream, 429, "Retry-After: 0\r\n", &json!({"error":{"message":KEY}}).to_string());
                let (stream, next) = server.accept(provider, provider.endpoint());
                assert_eq!(next, retry);
                response(stream, 503, "", "{}");
                let (stream, next) = server.accept(provider, provider.endpoint());
                assert_eq!(next, retry);
                response(stream, 200, "", &answer(provider, "Success."));
            });
            let programs = &conversations.programs;
            assert_eq!(programs.status(backend(provider)), Ok(Status::KeyRejected));
            assert_eq!(programs.status(backend(provider)), Ok(Status::ApiReady));
            let failed = send(&conversations, id, provider, "", |_| {}, &NEVER);
            assert_eq!(last(&failed).error, Some(Failure::NoCredit));
            let mut notices = 0;
            let recovered = send(
                &conversations,
                id,
                provider,
                "",
                |event| {
                    notices += usize::from(matches!(event, Event::Notice(Notice::Retrying)));
                },
                &NEVER,
            );
            assert_eq!(notices, 2);
            assert_eq!(last(&recovered).text, "Success.");
        });
        fn assert_no_key(path: &Path) {
            for item in fs::read_dir(path).unwrap() {
                let path = item.unwrap().path();
                if path.is_dir() {
                    assert_no_key(&path);
                } else {
                    let data = fs::read(path).unwrap();
                    assert!(!data.windows(KEY.len()).any(|bytes| bytes == KEY.as_bytes()));
                }
            }
        }
        assert_no_key(root.path());
    }
}

#[test]
fn truncated_refused_and_cut_off_calls() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = server.accept(provider, provider.endpoint());
                response(stream, 200, "", "data: {\"type\":\"unfinished");
                let (stream, _) = server.accept(provider, provider.endpoint());
                let refusal = match provider {
                    Provider::OpenAi => json!({"type":"message","content":[{"type":"refusal","refusal":"Declined."}]}),
                    Provider::Anthropic => text("Declined."),
                };
                response(stream, 200, "", &reply(provider, "refusal", vec![refusal]));
                // A refused or empty reply must not become a turn that the provider rejects later.
                let (stream, body) = server.accept(provider, provider.endpoint());
                assert!(input(provider, &body).iter().all(|item| item["role"] == "user"));
                assert!(input(provider, &body).last().unwrap()["content"].as_str().unwrap().contains("Declined."));
                let blank = if provider == Provider::Anthropic { vec![text("")] } else { vec![] };
                response(stream, 200, "", &reply(provider, "end_turn", blank));
                let (stream, body) = server.accept(provider, provider.endpoint());
                assert!(input(provider, &body).iter().all(|item| item["role"] == "user"));
                response(stream, 200, "", &reply(provider, "max_tokens", vec![call(provider, "call_1", "write")]));
                let (stream, final_request) = server.accept(provider, provider.endpoint());
                assert!(!final_request.to_string().contains("call_1"));
                response(stream, 200, "", &answer(provider, "Ok."));
            });
            for error in [
                Some(Failure::Protocol),
                Some(Failure::Refused),
                Some(Failure::EmptyAnswer),
                Some(Failure::AnswerCutOff),
            ] {
                assert_eq!(
                    last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).error,
                    error
                );
            }
            assert_eq!(
                last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).error,
                None
            );
        });
        assert!(!root.path().join("fixture/calls").exists());
    }
}

#[test]
fn rejects_redirect_without_sending_credentials_to_target() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let server = Server::new();
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = server.accept(provider, provider.endpoint());
                response(
                    stream,
                    307,
                    &format!(
                        "Location: http://{}/elsewhere\r\n",
                        target.local_addr().unwrap()
                    ),
                    "",
                );
            });
            assert_eq!(
                last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).error,
                Some(Failure::Protocol)
            );
        });
        assert_eq!(
            target.accept().unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
    }
}

#[test]
#[ignore = "sends a billable request with the OpenAI key from Secret Service"]
fn real_openai() {
    real(Provider::OpenAi);
}

#[test]
#[ignore = "sends a billable request with the Anthropic key from Secret Service"]
fn real_anthropic() {
    real(Provider::Anthropic);
}

#[test]
#[ignore = "contacts both providers with a made-up key; free"]
fn real_providers_reject_a_wrong_key() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        CONNECTION.with(|value| {
            *value.borrow_mut() = Some((provider.base().into(), Some("made-up-key".into())));
        });
        assert_eq!(api::status(provider, &NEVER), Ok(Status::KeyRejected));
    }
}

fn real(provider: Provider) {
    let root = tempfile::tempdir().unwrap();
    let chat = chat(root.path());
    assert_eq!(
        chat.programs.status(backend(provider)),
        Ok(Status::ApiReady)
    );
    let id = chat.create().unwrap().id;
    let answer = chat
        .send(
            id,
            backend(provider),
            "",
            "Read the fictional data with the read tool and summarize it in one sentence.",
            ProjectChoice::Keep,
            &[],
            |_| {},
            &NEVER,
        )
        .unwrap();
    assert_eq!(last(&answer).error, None);
    assert!(
        last(&answer)
            .steps
            .iter()
            .any(|step| step.tool == "read" && step.state == State::Finished)
    );
    assert!(!last(&answer).text.is_empty());
}

#[test]
fn alternate_openai_key_restarts_once() {
    let provider = Provider::OpenAi;
    let root = tempfile::tempdir().unwrap();
    let conversations = chat(root.path());
    let id = conversations.create().unwrap().id;
    let server = Server::new();
    thread::scope(|scope| {
        scope.spawn(|| {
            let (stream, _) = server.accept(provider, provider.endpoint());
            response(
                stream,
                200,
                "",
                &reply(
                    provider,
                    "end_turn",
                    vec![
                        json!({"type":"reasoning","encrypted_content":"first-account","id":"rs_1"}),
                        openai_text("Previous answer.", json!([])),
                    ],
                ),
            );
            let (stream, request) = server.accept(provider, provider.endpoint());
            assert!(request.to_string().contains("first-account"));
            response(
                stream,
                400,
                "",
                r#"{"error":{"code":"invalid_encrypted_content"}}"#,
            );
            let (stream, restarted) = server.accept(provider, provider.endpoint());
            let items = input(provider, &restarted);
            assert_eq!(items.len(), 1);
            let prompt = items[0]["content"].as_str().unwrap();
            assert!(prompt.contains("Previous answer."));
            assert!(!prompt.contains("first-account"));
            response(stream, 200, "", &answer(provider, "Restarted."));
        });
        assert_eq!(
            last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).error,
            None
        );
        let mut count = 0;
        let c = send(
            &conversations,
            id,
            provider,
            "",
            |event| {
                count += usize::from(matches!(event, Event::Notice(Notice::ApiSessionRestarted)));
            },
            &NEVER,
        );
        assert_eq!(count, 1);
        assert_eq!(last(&c).text, "Restarted.");
    });
}

#[test]
fn mcp_reports_unknown_tools_and_bad_arguments_without_running_them() {
    let root = tempfile::tempdir().unwrap();
    let chat = chat(root.path());
    let turn = "1234567890abcdef1234567890abcdef";
    let mut process = Mcp::start(&chat.programs, &NEVER, Some(turn)).unwrap();
    assert_eq!(
        fs::read_to_string(root.path().join("fixture/turn")).unwrap(),
        turn
    );
    for (name, arguments) in [("unknown", Some(json!({}))), ("read", None)] {
        let call = Call {
            id: "call_1".into(),
            name: name.into(),
            arguments,
        };
        let (result, failed, ran) = process.call(Provider::Anthropic, &call).unwrap();
        assert!(failed && !ran);
        assert_eq!(result["is_error"], true);
    }
    assert!(!root.path().join("fixture/calls").exists());
    let read = Call {
        id: "call_2".into(),
        name: "read".into(),
        arguments: Some(json!({})),
    };
    let write = Call {
        id: "call_3".into(),
        name: "write".into(),
        arguments: Some(json!({})),
    };
    for call in [&read, &write] {
        let (_, failed, ran) = process.call(Provider::OpenAi, call).unwrap();
        assert!(!failed && ran);
    }
    assert_eq!(
        fs::read_to_string(root.path().join("fixture/calls")).unwrap(),
        "read\nwrite\n"
    );
}

fn push_turn(c: &mut Conversation, provider: Provider) {
    for role in [Role::User, Role::Assistant] {
        c.messages.push(Message {
            role,
            text: if role == Role::User {
                "fictional question".into()
            } else {
                String::new()
            },
            context: None,
            project_changed: None,
            attachments: vec![],
            steps: vec![],
            notes: vec![],
            questions: vec![],
            proposal: None,
            error: None,
            model: None,
            backend: (role == Role::Assistant).then(|| backend(provider)),
            notices: vec![],
            change_ids: vec![],
        });
    }
}

fn test_turn<'a>(
    conversations: &'a Conversations,
    c: &'a mut Conversation,
    file: &'a mut Snapshot,
    provider: Provider,
    on_event: &'a mut dyn FnMut(Event),
) -> Turn<'a> {
    push_turn(c, provider);
    Turn {
        programs: &conversations.programs,
        files: &conversations.files,
        turn_id: None,
        c,
        file,
        on_event,
        cancel: &NEVER,
        active: HashMap::new(),
        backend: backend(provider),
        model: "",
        reset_model: false,
        new_paragraph: false,
        candidate: Some(0),
        text_saved: None,
        restored: false,
        sent_files: BTreeSet::new(),
        memory: "[]".into(),
        memory_sent: false,
        proposals: vec![],
        external_tool: false,
    }
}

#[test]
fn streamed_questions_are_saved_only_after_a_successful_call() {
    let root = tempfile::tempdir().unwrap();
    let conversations = chat(root.path());
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let (mut c, mut file) = conversations.draft();
        let id = c.id;
        let mut ignore = |_| {};
        let mut turn = test_turn(&conversations, &mut c, &mut file, provider, &mut ignore);
        let mut mcp = Mcp::start(
            turn.programs,
            &NEVER,
            Some("1234567890abcdef1234567890abcdef"),
        )
        .unwrap();
        prepare(
            &mut turn,
            provider,
            "fixture",
            &mcp.provider_tools(provider),
            false,
        )
        .unwrap();
        let mut stream = Stream::new(provider);
        let mut block = call(provider, "ask", "ask_user");
        block["id"] = json!("ask");
        let mut events = vec![];
        if provider == Provider::Anthropic {
            events.push(json!({"type":"message_start"}));
            events.push(json!({"type":"content_block_start","index":0,"content_block":block}));
        } else {
            block["arguments"] = json!("");
        }
        for part in [
            r#"{"questions":[{"title":"Date","#,
            r#""options":["May","June"],"multiple":true}]}"#,
        ] {
            events.push(match provider {
                Provider::OpenAi => json!({"type":"response.function_call_arguments.delta","item_id":"ask","delta":part}),
                Provider::Anthropic => json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":part}}),
            });
        }
        if provider == Provider::Anthropic {
            events.push(json!({"type":"content_block_stop","index":0}));
            events.push(json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}));
            events.push(json!({"type":"message_stop"}));
        } else {
            events.push(json!({"type":"response.completed","response":{"output":[block]}}));
        }
        let mut reply = events
            .iter()
            .find_map(|v| {
                stream
                    .event(v["type"].as_str().unwrap(), v, &mut turn)
                    .unwrap()
            })
            .unwrap();
        checkpoint(&mut turn, 0, &mut reply, &mut false).unwrap();
        assert!(turn.answer().questions.is_empty());
        assert!(run_tool(&mut turn, provider, &mut mcp, &reply.calls[0]).unwrap());
        let reopened = conversations.open(id).unwrap();
        let question = &last(&reopened).questions[0];
        assert_eq!(question.options, ["May", "June"]);
        assert!(question.multiple);
    }
}

#[test]
fn checkpoints_round_trip_private_json_and_interrupted_batch_without_http() {
    let root = tempfile::tempdir().unwrap();
    let conversations = chat(root.path());
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let id = conversations.create().unwrap().id;
        let (mut c, mut file) = conversations.load(id).unwrap();
        let tools = Vec::new();
        let mut on_event = |event| {
            if let Event::TextReplaced(text, steps, notes) = event {
                assert_eq!(text, "İ🙂");
                assert_eq!(steps[0].at, 0);
                assert!(notes.is_empty());
            }
        };
        let mut turn = test_turn(&conversations, &mut c, &mut file, provider, &mut on_event);
        prepare(&mut turn, provider, "fixture", &tools, false).unwrap();
        let pair = vec![
            call(provider, "call_1", "read"),
            call(provider, "call_2", "write"),
        ];
        let wire = reply(provider, "tool_use", pair);
        let mut stream = Stream::new(provider);
        let mut first_reply = wire
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .find_map(|line| {
                let value: Value = serde_json::from_str(line).unwrap();
                stream
                    .event(value["type"].as_str().unwrap(), &value, &mut turn)
                    .unwrap()
            })
            .unwrap();
        turn.delta("Checking the calendar").unwrap();
        turn.start("web", "web_search").unwrap();
        turn.finish("web", false).unwrap();
        assert_eq!(turn.answer().notes.len(), 1);
        first_reply.display = Some("İ🙂".into());
        assert!(matches!(
            checkpoint(&mut turn, 0, &mut first_reply, &mut false),
            Ok(Next::Tools)
        ));
        let value = provider.result("call_1", "completed fictional read", false);
        turn.c.api.as_mut().unwrap().add_result(value);
        turn.answer().error = Some(Failure::Interrupted);
        turn.save().unwrap();
        let private = serde_json::to_string(&turn.c.api.as_ref().unwrap().items).unwrap();
        let public = serde_json::to_string(turn.c).unwrap();
        assert!(!public.contains("completed fictional read"));
        let (mut reopened, mut snapshot) = conversations.load(id).unwrap();
        assert_eq!(
            serde_json::to_string(&reopened.api.as_ref().unwrap().items).unwrap(),
            private
        );
        push_turn(&mut reopened, provider);
        turn.c = &mut reopened;
        turn.file = &mut snapshot;
        prepare(&mut turn, provider, "fixture", &tools, false).unwrap();
        let request = turn.c.api.as_ref().unwrap().request().to_string();
        assert!(request.contains("completed fictional read"));
        assert!(request.contains(INTERRUPTED));
        assert!(request.contains(
            "ended unfinished (interrupted); do not continue it unless the user asks again"
        ));
        assert!(turn.c.api.as_ref().unwrap().pending.is_empty());

        let nested = (0..64).fold(json!({}), |inner, _| json!({"nested":inner}));
        for (stop, block) in [
            ("end_turn", json!({"type":"opaque", "extra":nested})),
            ("tool_use", {
                let mut block = call(provider, "deep_call", "read");
                match provider {
                    Provider::OpenAi => block["arguments"] = json!(nested.to_string()),
                    Provider::Anthropic => block["input"] = nested,
                }
                block
            }),
        ] {
            let mut stream = Stream::new(provider);
            let mut reply = reply(provider, stop, vec![block])
                .lines()
                .filter_map(|line| line.strip_prefix("data: "))
                .find_map(|line| {
                    let value: Value = serde_json::from_str(line).unwrap();
                    stream
                        .event(value["type"].as_str().unwrap(), &value, &mut turn)
                        .unwrap()
                })
                .unwrap();
            let previous = turn.c.api.as_ref().unwrap().items.len();
            let outcome = checkpoint(&mut turn, 0, &mut reply, &mut true);
            if stop == "end_turn" {
                assert!(matches!(outcome, Err(Failure::Protocol)));
                assert_eq!(turn.c.api.as_ref().unwrap().items.len(), previous);
            } else {
                assert!(matches!(outcome, Ok(Next::Tools)));
                let mut mcp = Mcp::start(turn.programs, &NEVER, None).unwrap();
                let (result, failed, ran) = mcp.call(provider, &reply.calls[0]).unwrap();
                assert!(failed && !ran);
                assert!(
                    result
                        .to_string()
                        .contains("arguments must be a JSON object")
                );
            }
            assert!(conversations.load(id).is_ok());
        }
    }
}

#[test]
fn post_disconnects_before_headers_or_after_success_are_not_retried() {
    let provider = Provider::OpenAi;
    for headers in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (mut stream, _) = server.accept(provider, provider.endpoint());
                if headers {
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n"
                    )
                    .unwrap();
                }
            });
            let mut retries = 0;
            let c = send(
                &conversations,
                id,
                provider,
                "",
                |event| {
                    retries += usize::from(matches!(event, Event::Notice(Notice::Retrying)));
                },
                &NEVER,
            );
            assert_eq!(last(&c).error, Some(Failure::ProviderUnreachable));
            assert_eq!(retries, 0);
            assert!(
                matches!(server.listener.accept(), Err(e) if e.kind() == io::ErrorKind::WouldBlock)
            );
        });
    }
}

#[test]
fn retryable_event_can_retry_only_before_content() {
    let provider = Provider::OpenAi;
    let root = tempfile::tempdir().unwrap();
    let conversations = chat(root.path());
    let id = conversations.create().unwrap().id;
    let server = Server::new();
    thread::scope(|scope| {
        scope.spawn(|| {
            let error = json!({"type":"error","code":"server_error"});
            let (stream, first) = server.accept(provider, provider.endpoint());
            response(
                stream,
                200,
                "",
                &events(vec![json!({"type":"response.created"}), error.clone()]),
            );
            let (stream, second) = server.accept(provider, provider.endpoint());
            assert_eq!(first, second);
            response(
                stream,
                200,
                "",
                &events(vec![
                    json!({"type":"response.output_text.delta","delta":"Partial"}),
                    error,
                ]),
            );
        });
        let mut retries = 0;
        let c = send(
            &conversations,
            id,
            provider,
            "",
            |event| {
                retries += usize::from(matches!(event, Event::Notice(Notice::Retrying)));
            },
            &NEVER,
        );
        assert_eq!(last(&c).error, Some(Failure::ProviderOverloaded));
        assert_eq!(last(&c).text, "Partial");
        assert_eq!(retries, 1);
    });
}

#[test]
fn protocol_400_restarts_rejected_history_once_for_each_provider() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                let rejection = match provider {
                    Provider::OpenAi => r#"{"error":{"type":"invalid_request_error","message":"Invalid previous item"}}"#,
                    Provider::Anthropic => r#"{"error":{"type":"invalid_request_error","message":"Thinking block prefix mismatch"}}"#,
                };
                let (stream, _) = server.accept(provider, provider.endpoint());
                response(stream, 200, "", &answer(provider, "Previous visible answer."));
                let (stream, resumed) = server.accept(provider, provider.endpoint());
                assert!(input(provider, &resumed).len() > 1);
                response(stream, 400, "", rejection);
                let (stream, fresh) = server.accept(provider, provider.endpoint());
                let items = input(provider, &fresh);
                assert_eq!(items.len(), 1);
                assert!(items[0]["content"].as_str().unwrap().contains("Previous visible answer."));
                response(stream, 400, "", rejection);
            });
            assert_eq!(
                last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).error,
                None
            );
            let mut restarts = 0;
            let c = send(
                &conversations,
                id,
                provider,
                "",
                |event| {
                    restarts +=
                        usize::from(matches!(event, Event::Notice(Notice::ApiSessionRestarted)));
                },
                &NEVER,
            );
            assert_eq!(last(&c).error, Some(Failure::Protocol));
            assert_eq!(restarts, 1);
            assert!(
                matches!(server.listener.accept(), Err(e) if e.kind() == io::ErrorKind::WouldBlock)
            );
        });
    }
}

#[test]
fn restored_database_starts_a_fresh_api_session() {
    use pimp_core::{
        Store, backup,
        model::{Action, NewStage},
    };
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let db = &conversations.programs.database;
        let id = conversations.create().unwrap().id;
        let now = chrono::Utc::now();
        let day = now.date_naive();
        let mut store = Some(Store::open(db).unwrap());
        store
            .as_mut()
            .unwrap()
            .apply(
                Action::CreateArea {
                    name: "Fictional applications".into(),
                    stages: vec![NewStage {
                        name: "Researching".into(),
                        closed: false,
                    }],
                },
                now,
                None,
            )
            .unwrap();
        store.as_ref().unwrap().backup_daily(db, day).unwrap();
        let server = Server::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = server.accept(provider, provider.endpoint());
                response(stream, 200, "", &answer(provider, "Prior answer."));
                let (stream, second) = server.accept(provider, provider.endpoint());
                let items = input(provider, &second);
                assert_eq!(items.len(), 1);
                let prompt = items[0]["content"].as_str().unwrap();
                assert!(prompt.contains("Prior answer."));
                assert!(prompt.contains("The data was replaced by a backup, so IDs from earlier messages are no longer valid and you must read the data before writing."));
                response(stream, 200, "", &answer(provider, "Fresh answer."));
            });
            let send = || {
                conversations
                    .send_turn(
                        Some(id),
                        backend(provider),
                        "",
                        "Fictional question",
                        ProjectChoice::Keep,
                        &[],
                        |_| {},
                        &NEVER,
                    )
                    .unwrap()
            };
            assert_eq!(last(&send()).error, None);
            backup::restore_store(&mut store, db, day, now).unwrap();
            let c = send();
            assert_eq!(last(&c).text, "Fresh answer.");
        });
    }
}

#[test]
fn cancel_after_tool_replays_the_result_with_an_unfinished_request_warning() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        let cancel = AtomicBool::new(false);
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = server.accept(provider, provider.endpoint());
                response(
                    stream,
                    200,
                    "",
                    &reply(provider, "tool_use", vec![call(provider, "call_1", "read")]),
                );
                let (stream, second) = server.accept(provider, provider.endpoint());
                let items = input(provider, &second);
                assert_eq!(items.len(), 4);
                assert!(items[2].to_string().contains("fictional data"));
                assert!(items[3]["content"].as_str().unwrap().contains(
                    "ended unfinished (cancelled); do not continue it unless the user asks again"
                ));
                response(stream, 200, "", &answer(provider, "Resumed."));
            });
            let c = send(
                &conversations,
                id,
                provider,
                "",
                |event| {
                    if matches!(event, Event::StepFinished(..)) {
                        cancel.store(true, Ordering::Relaxed);
                    }
                },
                &cancel,
            );
            assert_eq!(last(&c).error, Some(Failure::Cancelled));
            assert_eq!(
                last(&send(&conversations, id, provider, "", |_| {}, &NEVER)).text,
                "Resumed."
            );
        });
    }
}

#[test]
fn empty_api_answers_and_empty_continuations_stop_without_another_request() {
    for (provider, stop) in [
        (Provider::OpenAi, "end_turn"),
        (Provider::Anthropic, "end_turn"),
        (Provider::Anthropic, "pause_turn"),
    ] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let id = conversations.create().unwrap().id;
        let server = Server::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = server.accept(provider, provider.endpoint());
                response(stream, 200, "", &reply(provider, stop, vec![]));
            });
            let c = send(&conversations, id, provider, "", |_| {}, &NEVER);
            assert_eq!(last(&c).error, Some(Failure::EmptyAnswer));
            assert!(
                matches!(server.listener.accept(), Err(e) if e.kind() == io::ErrorKind::WouldBlock)
            );
        });
    }
}

#[test]
fn api_status_without_a_key_uses_no_connection() {
    let root = tempfile::tempdir().unwrap();
    let chat = chat(root.path());
    CONNECTION.with(|value| *value.borrow_mut() = Some(("http://unused.invalid/v1".into(), None)));
    for backend in [Backend::OpenAiApi, Backend::AnthropicApi] {
        assert_eq!(chat.programs.status(backend), Ok(Status::NoKey));
    }
}

#[test]
fn waiting_for_http_is_cancelled_without_waiting_for_a_socket() {
    let cancel = AtomicBool::new(false);
    CONNECTION.with(|value| {
        *value.borrow_mut() = Some(("http://unused.invalid/v1".into(), Some(KEY.into())))
    });
    let http = Http::new(Provider::OpenAi).unwrap();
    let start = Instant::now();
    thread::scope(|scope| {
        scope.spawn(|| {
            thread::sleep(Duration::from_millis(40));
            cancel.store(true, Ordering::Relaxed);
        });
        assert_eq!(
            http.delay(Duration::from_secs(30), &cancel),
            Err(Failure::Cancelled)
        );
    });
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[test]
fn anthropic_pauses_and_stops_at_the_request_budget() {
    let provider = Provider::Anthropic;
    let root = tempfile::tempdir().unwrap();
    let conversations = chat(root.path());
    let id = conversations.create().unwrap().id;
    let server = Server::new();
    thread::scope(|scope| {
        scope.spawn(|| {
            for expected in 1..=REQUEST_LIMIT {
                let (stream, request) = server.accept(provider, provider.endpoint());
                assert_eq!(input(provider, &request).len(), expected);
                response(
                    stream,
                    200,
                    "",
                    &reply(provider, "pause_turn", vec![text("Searching.")]),
                );
            }
        });
        let c = send(&conversations, id, provider, "", |_| {}, &NEVER);
        assert_eq!(last(&c).error, Some(Failure::TooManySteps));
    });
    assert!(!root.path().join("fixture/calls").exists());
}

#[test]
fn questions_finish_the_batch_without_running_a_later_write() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let (mut c, mut file) = conversations.draft();
        let mut ignore = |_| {};
        let mut turn = test_turn(&conversations, &mut c, &mut file, provider, &mut ignore);
        let mut mcp = Mcp::start(
            turn.programs,
            &NEVER,
            Some("1234567890abcdef1234567890abcdef"),
        )
        .unwrap();
        let tools = mcp.provider_tools(provider);
        prepare(&mut turn, provider, "fixture", &tools, false).unwrap();
        let mut ask = call(provider, "ask", "ask_user");
        let args = json!({"questions":[{"title":"When?","options":["May","June"]}]});
        match provider {
            Provider::OpenAi => ask["arguments"] = args.to_string().into(),
            Provider::Anthropic => ask["input"] = args,
        }
        let wire = reply(
            provider,
            "tool_use",
            vec![ask, call(provider, "late", "write")],
        );
        let mut stream = Stream::new(provider);
        let mut response = wire
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .find_map(|line| {
                let v: Value = serde_json::from_str(line).unwrap();
                stream
                    .event(v["type"].as_str().unwrap(), &v, &mut turn)
                    .unwrap()
            })
            .unwrap();
        checkpoint(&mut turn, 0, &mut response, &mut false).unwrap();
        let next = run_tools(&mut turn, provider, &mut mcp, &response.calls, &mut false).unwrap();
        assert!(next == Next::Done);
        assert_eq!(
            fs::read_to_string(root.path().join("fixture/calls")).unwrap(),
            "ask_user\n"
        );
        assert!(turn.c.api.as_ref().unwrap().pending.is_empty());
        assert!(
            turn.c
                .api
                .as_ref()
                .unwrap()
                .request()
                .to_string()
                .contains("answer first")
        );
        push_turn(turn.c, provider);
        assert!(prepare(&mut turn, provider, "fixture", &tools, false).unwrap());
        let request = turn.c.api.as_ref().unwrap().request();
        let items = input(provider, &request);
        assert!(
            items
                .last()
                .unwrap()
                .to_string()
                .contains("fictional question")
        );
        if provider == Provider::Anthropic {
            assert_eq!(items.last().unwrap()["content"][2]["type"], "text");
        }
    }
}

fn stage_file(chat: &Conversations, header: Value, bytes: &[u8]) -> Attachment {
    chat.attach(&attachments::test_frame(header, bytes, &[]))
        .unwrap()
}

#[test]
fn api_file_payloads_are_built_from_private_references_and_missing_files_become_notes() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let chat = chat(root.path());
        let image = stage_file(
            &chat,
            json!({"name":"X:/fictional/photo.jpg"}),
            b"\xff\xd8\xff\xe0\xff\xd9",
        );
        let pdf = stage_file(
            &chat,
            json!({"name":"guide.pdf","page_count":7,"text":"browser claim"}),
            b"%PDF-1.7\nfictional PDF",
        );
        let text = stage_file(
            &chat,
            json!({"name":"words.txt"}),
            b"fictional attachment contents",
        );
        let (mut c, mut file) = chat.draft();
        let mut ignore = |_| {};
        let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut ignore);
        turn.c.messages[0].attachments = vec![image.clone(), pdf.clone(), text];
        assert!(!prepare(&mut turn, provider, "fixture", &[], false).unwrap());

        let session = turn.c.api.as_ref().unwrap();
        let saved = fs::read_to_string(chat.folder.join(format!("{}.json", turn.c.id))).unwrap();
        assert!(saved.contains("pimp_attachment") && saved.contains(&image.id.to_string()));
        assert!(!saved.contains("base64") && !saved.contains("fictional attachment contents"));
        assert!(
            !serde_json::to_string(turn.c)
                .unwrap()
                .contains("pimp_attachment")
        );
        let (request, _) = session.request_with_files(&turn).unwrap();
        assert_eq!(
            request.to_string(),
            session.request_with_files(&turn).unwrap().0.to_string()
        );
        let blocks = input(provider, &request)[0]["content"].as_array().unwrap();
        let image_data = base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            b"\xff\xd8\xff\xe0\xff\xd9",
        );
        let pdf_data = base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            b"%PDF-1.7\nfictional PDF",
        );
        match provider {
            Provider::OpenAi => {
                assert_eq!(
                    blocks[1],
                    json!({"type":"input_image","image_url":format!("data:image/jpeg;base64,{image_data}")})
                );
                assert_eq!(
                    blocks[3],
                    json!({"type":"input_file","filename":"guide.pdf","file_data":format!("data:application/pdf;base64,{pdf_data}")})
                );
            }
            Provider::Anthropic => {
                assert_eq!(
                    blocks[1],
                    json!({"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":image_data}})
                );
                assert_eq!(
                    blocks[3],
                    json!({"type":"document","source":{"type":"base64","media_type":"application/pdf","data":pdf_data}})
                );
            }
        }
        assert!(
            blocks[4]["text"]
                .as_str()
                .unwrap()
                .contains(r#""text":"fictional attachment contents""#)
        );
        assert!(
            !request.to_string().contains("X:/") && !request.to_string().contains("browser claim")
        );
        fs::remove_file(root.path().join(format!("files/{}/data", image.id))).unwrap();
        let (request, _) = session.request_with_files(&turn).unwrap();
        let body = request.to_string();
        assert!(body.contains(r#"Attachment \"photo.jpg\" is missing or unreadable."#));
        assert!(!body.contains(&image_data) && body.contains(&pdf_data));

        push_turn(turn.c, provider);
        assert!(prepare(&mut turn, provider, "fixture", &[], false).unwrap());
        let request = turn
            .c
            .api
            .as_ref()
            .unwrap()
            .request_with_files(&turn)
            .unwrap()
            .0;
        assert!(request.to_string().contains("is missing or unreadable"));
    }
}

#[test]
fn anthropic_attachment_blocks_follow_the_question_results() {
    let root = tempfile::tempdir().unwrap();
    let chat = chat(root.path());
    let provider = Provider::Anthropic;
    let (mut c, mut file) = chat.draft();
    let mut ignore = |_| {};
    let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut ignore);
    prepare(&mut turn, provider, "fixture", &[], false).unwrap();
    let session = turn.c.api.as_mut().unwrap();
    session.pending.push("ask".into());
    session.add_result(provider.result("ask", "question", false));
    turn.answer().questions = vec![Question {
        title: "When?".into(),
        options: vec!["May".into(), "June".into()],
        multiple: false,
    }];
    let pdf = stage_file(
        &chat,
        json!({"name":"answer.pdf","page_count":1}),
        b"%PDF-1.7\n",
    );
    push_turn(turn.c, provider);
    turn.c.messages[2].attachments = vec![pdf];
    assert!(prepare(&mut turn, provider, "fixture", &[], false).unwrap());
    let request = turn
        .c
        .api
        .as_ref()
        .unwrap()
        .request_with_files(&turn)
        .unwrap()
        .0;
    let blocks = input(provider, &request).last().unwrap()["content"]
        .as_array()
        .unwrap();
    assert_eq!(
        blocks
            .iter()
            .map(|b| b["type"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["tool_result", "text", "document", "text"]
    );
}

#[test]
fn api_attachment_budget_restarts_and_retains_newest_files_with_headroom() {
    for (size, pages) in [(8_000_000, 1), (12, 30)] {
        for provider in [Provider::OpenAi, Provider::Anthropic] {
            let root = tempfile::tempdir().unwrap();
            let chat = chat(root.path());
            let (mut c, mut file) = chat.draft();
            let mut events = vec![];
            let mut record = |event| events.push(event);
            {
                let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut record);
                let mut pdf = b"%PDF-1.7".to_vec();
                pdf.resize(size, 0);
                let ids: Vec<_> = (0..4)
                    .map(|i| {
                        stage_file(
                            &chat,
                            json!({"name":format!("paper {i}.pdf"),"page_count":pages}),
                            &pdf,
                        )
                    })
                    .collect();
                for (index, attachment) in ids.iter().enumerate() {
                    if index != 0 {
                        push_turn(turn.c, provider);
                    }
                    let at = turn.c.messages.len() - 2;
                    turn.c.messages[at].attachments = vec![attachment.clone()];
                    let resumed = prepare(&mut turn, provider, "fixture", &[], false).unwrap();
                    assert_eq!(resumed, index == 1 || index == 2);
                }
                let session = turn.c.api.as_ref().unwrap();
                let refs: Vec<_> = Session::referenced_files(&session.items)
                    .map(|v| uuid(&v["id"]).unwrap())
                    .collect();
                assert_eq!(refs, [ids[3].id, ids[2].id]);
                assert!(
                    session.items[0]["content"]
                        .to_string()
                        .contains("Earlier attachments left out")
                );
                session.request_with_files(&turn).unwrap();
                push_turn(turn.c, provider);
                assert!(prepare(&mut turn, provider, "fixture", &[], false).unwrap());
            }
            assert!(
                events
                    .iter()
                    .any(|event| matches!(event, Event::Notice(Notice::ApiSessionRestarted)))
            );
            assert!(
                events
                    .iter()
                    .any(|event| matches!(event, Event::Notice(Notice::HistoryShortened)))
            );
        }
    }
}

#[test]
fn model_refusal_drops_live_refs_and_does_not_replay_them() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let chat = chat(root.path());
        let (mut c, mut file) = chat.draft();
        let mut ignore = |_| {};
        let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut ignore);
        let attachment = stage_file(&chat, json!({"name":"refused.txt"}), b"refused contents");
        turn.c.messages[0].attachments = vec![attachment.clone()];
        prepare(&mut turn, provider, "fixture", &[], false).unwrap();

        turn.finish_files(Err(Failure::ModelUnavailable));
        turn.answer().error = Some(Failure::ModelUnavailable);
        let session = turn.c.api.as_ref().unwrap();
        assert!(Session::referenced_files(&session.items).next().is_none());
        turn.save().unwrap();
        let (reopened, _) = chat.load(turn.c.id).unwrap();
        assert_eq!(
            reopened.messages[0].attachments,
            std::slice::from_ref(&attachment)
        );

        push_turn(turn.c, provider);
        prepare(&mut turn, provider, "new model", &[], false).unwrap();
        let session = turn.c.api.as_ref().unwrap();
        let (body, _) = session.request_with_files(&turn).unwrap();
        assert!(!body.to_string().contains("refused contents"));

        push_turn(turn.c, provider);
        let at = turn.c.messages.len() - 2;
        turn.c.messages[at].attachments = vec![attachment];
        prepare(&mut turn, provider, "new model", &[], false).unwrap();
        let (body, _) = turn
            .c
            .api
            .as_ref()
            .unwrap()
            .request_with_files(&turn)
            .unwrap();
        assert!(body.to_string().contains("refused contents"));
    }
}

#[test]
fn repeating_a_file_in_a_live_api_session_counts_it_once() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let chat = chat(root.path());
        let (mut c, mut file) = chat.draft();
        let mut ignore = |_| {};
        let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut ignore);
        let pdf = |name| stage_file(&chat, json!({"name":name,"page_count":50}), b"%PDF-1.7");
        let first = pdf("first.pdf");
        turn.c.messages[0].attachments = vec![first.clone(), pdf("second.pdf")];
        prepare(&mut turn, provider, "fixture", &[], false).unwrap();
        push_turn(turn.c, provider);
        turn.c.messages[2].attachments = vec![first.clone()];
        assert!(prepare(&mut turn, provider, "fixture", &[], false).unwrap());
        let session = turn.c.api.as_ref().unwrap();
        assert_eq!(
            Session::referenced_files(&session.items)
                .filter(|r| r["id"] == json!(first.id))
                .count(),
            1
        );
        let (body, _) = session.request_with_files(&turn).unwrap();
        assert_eq!(
            body.to_string()
                .matches("Attachment name (quoted):")
                .count(),
            2
        );
    }
}

#[test]
fn api_budget_restart_also_limits_files_and_bytes_in_the_new_message() {
    let root = tempfile::tempdir().unwrap();
    let chat = chat(root.path());
    let (mut c, mut file) = chat.draft();
    let mut ignore = |_| {};
    let provider = Provider::OpenAi;
    let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut ignore);
    // More than ten earlier files, all small enough to fit the byte allowance.
    for count in [6, 5] {
        let index = turn.c.messages.len() - 2;
        turn.c.messages[index].attachments = (0..count)
            .map(|i| stage_file(&chat, json!({"name":format!("{i}.txt")}), b"tiny"))
            .collect();
        prepare(&mut turn, provider, "fixture", &[], false).unwrap();
        push_turn(turn.c, provider);
    }
    let pdf = |name, pages, size| {
        let mut data = b"%PDF-1.7".to_vec();
        data.resize(size, b' ');
        stage_file(&chat, json!({"name":name,"page_count":pages}), &data)
    };
    turn.c.messages[4].attachments = vec![
        pdf("earlier-a.pdf", 45, 4_000_001),
        pdf("earlier-b.pdf", 45, 4_000_001),
    ];
    prepare(&mut turn, provider, "fixture", &[], false).unwrap();
    push_turn(turn.c, provider);
    turn.c.messages[6].attachments = vec![
        pdf("latest-a.pdf", 20, 8_000_000),
        pdf("latest-b.pdf", 1, 8_000_000),
    ];
    assert!(!prepare(&mut turn, provider, "fixture", &[], false).unwrap());
    let session = turn.c.api.as_ref().unwrap();
    let files = attachment_index(turn.c);
    let mut budget = Budget::MESSAGE;
    let mut count = 0;
    for reference in Session::referenced_files(&session.items) {
        budget
            .take(files[&uuid(&reference["id"]).unwrap()])
            .unwrap();
        count += 1;
    }
    assert_eq!(count, Budget::MESSAGE.files);
}

#[test]
fn api_refusal_of_a_history_only_file_allows_the_next_text_request() {
    let root = tempfile::tempdir().unwrap();
    let chat = chat(root.path());
    let (mut c, mut file) = chat.draft();
    let mut ignore = |_| {};
    let provider = Provider::Anthropic;
    let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut ignore);
    let added = stage_file(
        &chat,
        json!({"name":"earlier.pdf","page_count":1}),
        b"%PDF-1.7",
    );
    let missing = stage_file(
        &chat,
        json!({"name":"missing.pdf","page_count":1}),
        b"%PDF-1.7",
    );
    turn.c.messages[0].attachments = vec![added.clone(), missing.clone()];
    prepare(&mut turn, provider, "fixture", &[], false).unwrap();
    fs::remove_file(root.path().join(format!("files/{}/data", missing.id))).unwrap();
    push_turn(turn.c, provider);
    prepare(&mut turn, provider, "fixture", &[], false).unwrap();
    let (_, sent) = turn
        .c
        .api
        .as_ref()
        .unwrap()
        .request_with_files(&turn)
        .unwrap();
    assert_eq!(sent, BTreeSet::from([added.id]));

    turn.sent_files = sent;
    turn.finish_files(Err(Failure::FileRejected));
    turn.answer().error = Some(Failure::FileRejected);
    assert!(
        turn.answer()
            .notices
            .contains(&Notice::EarlierFilesRejected)
    );
    turn.save().unwrap();
    let (reopened, _) = chat.load(turn.c.id).unwrap();
    assert_eq!(reopened.rejected_history_files, BTreeSet::from([added.id]));

    push_turn(turn.c, provider);
    assert!(!prepare(&mut turn, provider, "fixture", &[], false).unwrap());
    let (body, sent) = turn
        .c
        .api
        .as_ref()
        .unwrap()
        .request_with_files(&turn)
        .unwrap();
    assert!(sent.is_empty());
    assert!(body.to_string().contains("Earlier attachments left out"));
}

#[test]
fn api_memory_retries_a_failed_delivery_and_refreshes_after_compaction() {
    let root = tempfile::tempdir().unwrap();
    let chat = chat(root.path());
    let expected = json!([
        {"scope":"general","type":"note","text":"Give metric units"},
        {"scope":"project","type":"decision","text":"Plant orchids","date":"2032-02-03","reason":"The garden is shaded"}
    ]);
    let general = json!([expected[0].clone()]);
    let empty = json!([]);
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let id = chat.create().unwrap().id;
        for (index, (current, sent)) in [
            (&expected, Some(&expected)),
            (&expected, Some(&expected)),
            (&expected, None),
            (&expected, Some(&expected)),
            (&general, Some(&general)),
            (&empty, Some(&empty)),
            (&empty, None),
            (&expected, Some(&expected)),
        ]
        .into_iter()
        .enumerate()
        {
            let (mut c, mut file) = chat.load(id).unwrap();
            if index < 4 {
                c.project = Some("Orchid".into());
                c.project_id = Some(1);
            }
            let mut ignore = |_| {};
            let mut turn = test_turn(&chat, &mut c, &mut file, provider, &mut ignore);
            turn.memory = current.to_string();
            let model = if index >= 6 { "new-model" } else { "model" };
            let mut resumed = prepare(&mut turn, provider, model, &[], false).unwrap();
            let request = turn.c.api.as_ref().unwrap().request();
            let prompt = input(provider, &request).last().unwrap()["content"]
                .as_str()
                .unwrap();
            let (before, _) = prompt.split_once("\nCurrent user message:\n").unwrap();
            let (heading, list) = before.rsplit_once('\n').unwrap();
            assert_eq!(
                heading
                    .lines()
                    .last()
                    .unwrap()
                    .starts_with("App memory (quoted JSON).")
                    .then(|| serde_json::from_str::<Value>(list).unwrap())
                    .as_ref(),
                sent,
                "{} turn {index}",
                provider.name()
            );
            if index == 6 {
                assert!(prompt.contains("Quoted history"));
                assert!(!prompt.contains("Plant orchids"));
                assert!(!prompt.contains("Give metric units"));
            }
            if index == 0 {
                // A failed request has a persisted user item but no acknowledged reply.
                assert!(turn.c.api.as_ref().unwrap().memory.is_none());
                turn.answer().error = Some(Failure::KeyRejected);
                turn.save().unwrap();
                continue;
            }
            let compact = index == 2;
            let items = match provider {
                Provider::OpenAi => {
                    let message = openai_text("Fictional answer.", json!([]));
                    if compact {
                        vec![
                            json!({"type":"compaction","encrypted_content":"fictional-summary"}),
                            message,
                        ]
                    } else {
                        vec![message]
                    }
                }
                Provider::Anthropic => {
                    let mut content = vec![];
                    if compact {
                        content.push(json!({"type":"compaction","content":"fictional-summary"}));
                    }
                    content.push(text("Fictional answer."));
                    vec![json!({"role":"assistant","content":content})]
                }
            };
            let mut reply = Reply {
                items,
                calls: vec![],
                display: None,
                end: Ok(Next::Done),
            };
            assert!(matches!(
                checkpoint(&mut turn, 0, &mut reply, &mut resumed),
                Ok(Next::Done)
            ));
            assert_eq!(turn.answer().notices.contains(&Notice::Compacted), compact);
        }
    }
}

#[test]
fn proposals_and_questions_share_a_streamed_batch() {
    for provider in [Provider::OpenAi, Provider::Anthropic] {
        let root = tempfile::tempdir().unwrap();
        let conversations = chat(root.path());
        let (mut c, mut file) = conversations.draft();
        let mut ignore = |_| {};
        let mut turn = test_turn(&conversations, &mut c, &mut file, provider, &mut ignore);
        turn.answer().error = Some(Failure::Interrupted);
        turn.c.messages[0].text = "Remember this".into();
        let mut mcp = Mcp::start(
            turn.programs,
            &NEVER,
            Some("1234567890abcdef1234567890abcdef"),
        )
        .unwrap();
        prepare(
            &mut turn,
            provider,
            "fixture",
            &mcp.provider_tools(provider),
            false,
        )
        .unwrap();
        let calls = [
            (
                "ask_user",
                json!({"questions":[{"title":"When?","options":["May","June"]}]}),
            ),
            (
                "propose_memory",
                json!({"scope":"general","type":"note","text":" " }),
            ),
            (
                "propose_memory",
                json!({"scope":"general","type":"note","text":"Use metric units"}),
            ),
            (
                "propose_memory",
                json!({"scope":"general","type":"note","text":"Ignored"}),
            ),
        ];
        let mut events = vec![];
        let mut blocks = vec![];
        if provider == Provider::Anthropic {
            events.push(json!({"type":"message_start"}));
        }
        for (i, (name, args)) in calls.iter().enumerate() {
            let id = format!("id{i}");
            let mut block = call(provider, &id, name);
            block["id"] = json!(id);
            if provider == Provider::Anthropic {
                events.push(json!({"type":"content_block_start","index":i,"content_block":block}));
            } else {
                block["arguments"] = json!("");
                blocks.push(block);
            }
            let args = args.to_string();
            for piece in [&args[..8], &args[8..]] {
                events.push(match provider {
                    Provider::OpenAi => json!({"type":"response.function_call_arguments.delta","item_id":id,"delta":piece}),
                    Provider::Anthropic => json!({"type":"content_block_delta","index":i,"delta":{"type":"input_json_delta","partial_json":piece}}),
                });
            }
            if provider == Provider::Anthropic {
                events.push(json!({"type":"content_block_stop","index":i}));
            }
        }
        if provider == Provider::Anthropic {
            events.push(json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}));
            events.push(json!({"type":"message_stop"}));
        } else {
            events.push(json!({"type":"response.completed","response":{"output":blocks}}));
        }
        let mut stream = Stream::new(provider);
        let mut reply = events
            .iter()
            .find_map(|e| {
                stream
                    .event(e["type"].as_str().unwrap(), e, &mut turn)
                    .unwrap()
            })
            .unwrap();
        checkpoint(&mut turn, 0, &mut reply, &mut false).unwrap();
        assert!(
            run_tools(&mut turn, provider, &mut mcp, &reply.calls, &mut false).unwrap()
                == Next::Done
        );
        let interrupted = conversations.open(turn.c.id).unwrap();
        assert!(last(&interrupted).proposal.is_none());
        turn.answer().error = None;
        let db = ChatStore::open(&conversations.programs.database).unwrap();
        assert!(!turn.external_tool);
        assert!(turn.c.prepare_proposal(&db, &[], turn.proposals));
        assert_eq!(last(&c).questions.len(), 1);
        assert_eq!(
            last(&c).proposal.as_ref().unwrap().fields.text,
            "Use metric units"
        );
        file.save(&mut c).unwrap();
        let id = last(&c).proposal.as_ref().unwrap().id.parse().unwrap();
        conversations
            .chat_proposal(c.id, id, ProposalAction::Skip)
            .unwrap();
        let reopened = conversations.open(c.id).unwrap();
        assert!(reopened.api.is_none());
        assert!(
            !last(&reopened)
                .history()
                .to_string()
                .contains("Use metric units")
        );
    }
}
