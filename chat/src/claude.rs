use super::*;
use std::{fs, os::unix::fs::DirBuilderExt};

pub(super) fn signed_in(programs: &Programs, cancel: &AtomicBool) -> Result<()> {
    let mut cmd = programs.command(Backend::Claude, &programs.work);
    let mut p = Process::spawn(cmd.args(["auth", "status", "--json"]), cancel)?;
    p.close_input();
    let mut bytes = vec![];
    while let Some(line) = p.line()? {
        if bytes.len() + line.len() > 65536 {
            return Err(Failure::Protocol);
        }
        bytes.extend(line);
    }
    let auth: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::Protocol)?;
    if p.finish()? && auth["loggedIn"] == true && auth["authMethod"] == "claude.ai" {
        Ok(())
    } else {
        Err(Failure::NotSignedIn)
    }
}

// Claude's purge operates on an entire project. Never share that project across
// conversations, follow a symlink or purge a path supplied by a JSON file.
fn directory(programs: &Programs, id: Uuid) -> Result<PathBuf> {
    let root = programs.work.canonicalize().map_err(|_| Failure::Unsafe)?;
    if root
        .ancestors()
        .any(|dir| dir.join(".git").is_file() || dir.join(".git/HEAD").exists())
    {
        return Err(Failure::Unsafe);
    }
    Ok(root.join(id.to_string()))
}
pub(super) fn purge(programs: &Programs, c: &Conversation) -> bool {
    let Ok(dir) = directory(programs, c.id) else {
        return false;
    };
    if programs.validate().is_err()
        || c.claude_dir.as_ref() != Some(&dir)
        || store::private(&dir).is_err()
        || !fs::read_dir(&dir).is_ok_and(|mut files| files.next().is_none())
    {
        return false;
    }
    let mut cmd = programs.command(Backend::Claude, &programs.work);
    let result =
        Process::spawn(cmd.args(["purge", "--yes"]).arg(&dir), &NEVER).and_then(|mut p| p.finish());
    if result == Ok(true) {
        let _ = fs::remove_dir(dir);
        true
    } else {
        false
    }
}

/// The program has no command that lists models. These are its documented aliases.
pub(super) fn choices() -> Vec<Choice> {
    [
        ("fable", "Fable"),
        ("opus", "Opus"),
        ("sonnet", "Sonnet"),
        ("haiku", "Haiku"),
    ]
    .map(|(id, name)| Choice {
        id: id.into(),
        name: name.into(),
    })
    .into()
}

fn allowed(name: &str) -> bool {
    name == "WebSearch"
        || name
            .strip_prefix("mcp__pimp__")
            .is_some_and(|s| !s.is_empty())
}

fn refused(result: &Value) -> bool {
    ["result", "errors"]
        .iter()
        .any(|key| process::refused_model(&result[*key].to_string()))
}

fn coded_failure(error: &Value) -> Option<Failure> {
    if attachments::file_error(error) {
        return Some(Failure::FileRejected);
    }
    Some(match error.as_str()? {
        "rate_limit" | "billing_error" => Failure::UsageLimit,
        "overloaded" | "server_error" => Failure::ProviderOverloaded,
        "authentication_failed" => Failure::NotSignedIn,
        "model_not_found" => Failure::ModelUnavailable,
        _ => return None,
    })
}

fn event_failure(event: &Value) -> Option<Failure> {
    coded_failure(&event["error"])
        .or_else(|| attachments::file_error(event).then_some(Failure::FileRejected))
}

fn validate(init: &Value) -> Result<()> {
    let tools = init["tools"].as_array().ok_or(Failure::Unsafe)?;
    let servers = init["mcp_servers"].as_array().ok_or(Failure::Unsafe)?;
    if init["type"] != "system"
        || init["subtype"] != "init"
        || !tools.iter().all(|v| v.as_str().is_some_and(allowed))
        || servers.len() != 1
        || servers[0]["name"] != "pimp"
        || servers[0]["status"] != "connected"
    {
        return Err(Failure::Unsafe);
    }
    Ok(())
}

/// The installed way promises the user's plan. Stop if the program would bill an API key.
fn billed_to_plan(init: &Value) -> Result<()> {
    match init["apiKeySource"].as_str() {
        None | Some("none") => Ok(()),
        Some(_) => Err(Failure::NotSignedIn),
    }
}

pub(super) fn run(turn: &mut Turn, resume: Option<Uuid>, input: Vec<Value>) -> Result<()> {
    let programs = turn.programs;
    signed_in(programs, turn.cancel)?;
    let dir = directory(programs, turn.c.id)?;
    if let Some(saved) = &turn.c.claude_dir {
        if saved != &dir {
            return Err(Failure::Unsafe);
        }
    } else if let Err(error) = fs::DirBuilder::new().mode(0o700).create(&dir)
        && error.kind() != io::ErrorKind::AlreadyExists
    {
        return Err(Failure::Unsafe);
    }
    store::private(&dir).map_err(|_| Failure::Unsafe)?;
    if fs::read_dir(&dir)
        .map_err(|_| Failure::Unsafe)?
        .next()
        .is_some()
    {
        return Err(Failure::Unsafe);
    }
    if turn.c.claude_dir.is_none() {
        turn.c.claude_dir = Some(dir.clone());
        turn.save()?;
    }
    let mcp = json!({"mcpServers":{"pimp":{"command":programs.mcp,"args":programs.mcp_args(turn.turn_id)}}});
    let mut cmd = programs.command(Backend::Claude, &dir);
    cmd.args([
        "-p",
        "--restricted",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        &mcp.to_string(),
        "--tools",
        "WebSearch",
        "--allowedTools",
        "WebSearch,mcp__pimp",
        "--disable-slash-commands",
        "--permission-mode",
        "dontAsk",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
        "--settings",
        r#"{"autoMemoryEnabled":false,"claudeMdExcludes":["**"]}"#,
        "--append-system-prompt",
        SYSTEM,
    ]);
    // A resumed session may keep its earlier model. `default` is the alias that drops it.
    let model = if turn.model.is_empty() && turn.reset_model && resume.is_some() {
        "default"
    } else {
        turn.model
    };
    if !model.is_empty() {
        cmd.arg("--model").arg(model);
    }
    if let Some(id) = resume {
        cmd.arg("--resume").arg(id.to_string());
    }
    let mut p = Process::spawn(&mut cmd, turn.cancel)?;
    let mut line = json!({"type":"user","message":{"role":"user","content":input},
        "parent_tool_use_id":null,"session_id":""})
    .to_string();
    line.push('\n');
    let written = match p.write_turn_input(line.as_bytes(), false) {
        Err(Failure::Program) => false, // An early refusal can be waiting on stdout.
        result => {
            result?;
            true
        }
    };
    p.close_input();
    let init = match p.json() {
        Err(Failure::Program) if resume.is_some() && p.missing_session() => {
            return Err(Failure::LostSession);
        }
        // The program may turn the model down before it starts the session.
        Err(Failure::Program) if p.refused_model() => return Err(Failure::ModelUnavailable),
        Ok(v) if v["type"] == "result" && v["is_error"] == true => {
            if let Some(failure) = event_failure(&v) {
                return Err(failure);
            }
            if resume.is_some()
                && (process::lost(&v["result"].to_string())
                    || process::lost(&v["errors"].to_string()))
            {
                return Err(Failure::LostSession);
            }
            if refused(&v) {
                return Err(Failure::ModelUnavailable);
            }
            return Err(Failure::Unsafe);
        }
        value => value?,
    };
    validate(&init)?;
    billed_to_plan(&init)?;
    if !written {
        return Err(Failure::Program);
    }
    turn.answered_by(&init["model"]);
    turn.session(uuid(&init["session_id"])?, resume)?;
    p.begin_turn(INSTALLED_IDLE);
    let mut streamed = String::new();
    let mut inputs = HashMap::<u64, (String, String)>::new();
    let mut failure = Failure::Program;
    loop {
        let v = match p.json() {
            Err(Failure::Program) if failure != Failure::Program => return Err(failure),
            Err(Failure::Program) if p.refused_model() => return Err(Failure::ModelUnavailable),
            value => value?,
        };
        match string(&v["type"])? {
            "system" if v["subtype"] == "init" => return Err(Failure::Unsafe),
            "system" if v["subtype"] == "compact_boundary" => turn.installed_compaction(),
            "stream_event" => {
                let e = &v["event"];
                match string(&e["type"])? {
                    "message_start" => {
                        streamed.clear();
                        inputs.clear();
                        turn.new_paragraph = true;
                    }
                    "content_block_start" => {
                        let block = &e["content_block"];
                        tool(turn, block)?;
                        if block["name"] == "mcp__pimp__ask_user"
                            || block["name"] == "mcp__pimp__propose_memory"
                        {
                            inputs.insert(
                                e["index"].as_u64().unwrap_or_default(),
                                (string(&block["id"])?.into(), String::new()),
                            );
                        }
                    }
                    "content_block_delta" if e["delta"]["type"] == "input_json_delta" => {
                        if let Some((_, input)) =
                            inputs.get_mut(&e["index"].as_u64().unwrap_or_default())
                        {
                            input.push_str(e["delta"]["partial_json"].as_str().unwrap_or_default());
                        }
                    }
                    "content_block_stop" => {
                        if let Some((id, input)) =
                            inputs.remove(&e["index"].as_u64().unwrap_or_default())
                            && !input.is_empty()
                        {
                            turn.arguments(
                                &id,
                                &serde_json::from_str(&input).unwrap_or(Value::Null),
                            );
                        }
                    }
                    "content_block_delta" if e["delta"]["type"] == "text_delta" => {
                        let text = string(&e["delta"]["text"])?;
                        streamed.push_str(text);
                        turn.delta(text)?;
                    }
                    _ => {}
                }
            }
            "assistant" => {
                // An error message is written by the program, not by a model.
                if v["error"].is_null() {
                    turn.answered_by(&v["message"]["model"]);
                }
                failure = event_failure(&v).unwrap_or_else(|| {
                    if v["error"].is_string()
                        && process::refused_model(&v["message"]["content"].to_string())
                    {
                        Failure::ModelUnavailable
                    } else {
                        Failure::Program
                    }
                });
                let mut full = String::new();
                for block in v["message"]["content"]
                    .as_array()
                    .ok_or(Failure::Protocol)?
                {
                    tool(turn, block)?;
                    if block["type"] == "text" {
                        full.push_str(string(&block["text"])?);
                        // A non-streamed text block can precede a tool in the same message.
                        if let Some(tail) = full.strip_prefix(&streamed) {
                            turn.delta(tail)?;
                            streamed.push_str(tail);
                        }
                    }
                }
                streamed.clear();
            }
            "user" => {
                if let Some(parts) = v["message"]["content"].as_array() {
                    for b in parts.iter().filter(|b| b["type"] == "tool_result") {
                        turn.finish(string(&b["tool_use_id"])?, b["is_error"] == true)?;
                    }
                }
            }
            "result" => {
                if v["is_error"] == true || v["subtype"] != "success" {
                    if let Some(known) = event_failure(&v) {
                        return Err(known);
                    }
                    if failure == Failure::Program && refused(&v) {
                        return Err(Failure::ModelUnavailable);
                    }
                    return Err(failure);
                }
                if turn.c.messages.last().unwrap().text.is_empty() {
                    if let Some(text) = v["result"].as_str() {
                        turn.delta(text)?;
                    } else if turn.answer().questions.is_empty() && turn.proposals.is_empty() {
                        return Err(Failure::Protocol);
                    }
                }
                return if p.finish()? {
                    Ok(())
                } else {
                    Err(Failure::Program)
                };
            }
            _ => {}
        }
    }
}

fn tool(turn: &mut Turn, b: &Value) -> Result<()> {
    if b["type"] == "server_tool_use" || b["type"] == "web_search_tool_result" {
        turn.external_tool = true;
    }
    if b["type"] == "tool_use" || b["type"] == "server_tool_use" {
        let name = match string(&b["name"])? {
            "web_search" if b["type"] == "server_tool_use" => "WebSearch",
            name => name,
        };
        if !allowed(name) {
            return Err(Failure::Unsafe);
        }
        let id = string(&b["id"])?;
        turn.start(id, name)?;
        if let Some(input) = b.get("input") {
            turn.arguments(id, input);
        }
    } else if b["type"] == "web_search_tool_result" {
        turn.finish(
            string(&b["tool_use_id"])?,
            b["content"]["type"] == "web_search_tool_result_error",
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_api_key_never_replaces_the_plan() {
        assert_eq!(billed_to_plan(&json!({"apiKeySource":"none"})), Ok(()));
        assert_eq!(
            billed_to_plan(&json!({"apiKeySource":"/login managed key"})),
            Err(Failure::NotSignedIn)
        );
    }
}
