use super::*;
use std::os::unix::fs::DirBuilderExt;

const OFF: &[&str] = &[
    "shell_tool",
    "apps",
    "plugins",
    "hooks",
    "computer_use",
    "browser_use",
    "browser_use_external",
    "in_app_browser",
    "image_generation",
    "view_image",
    "memories",
    "code_mode",
    "multi_agent",
    "multi_agent_v2",
    "goals",
    "skill_mcp_dependency_install",
    // Only PIMP can ask questions. Native questions would keep the turn waiting.
    "defer_async_user_messaging",
    "sleep_tool",
];

struct Server<'a> {
    p: Process<'a>,
    seq: u64,
}

impl<'a> Server<'a> {
    fn connect(
        programs: &Programs,
        cwd: &Path,
        cancel: &'a AtomicBool,
        turn_id: Option<&str>,
    ) -> Result<Self> {
        let mut cmd = programs.command(Backend::Codex, cwd);
        // app-server does not accept exec's --ignore-user-config. Override the
        // whole table, then check the effective configuration before loading a thread.
        let table = format!(
            "mcp_servers={{pimp={{command={},args={},default_tools_approval_mode=\"approve\",required=true}}}}",
            json!(programs.mcp),
            json!(programs.mcp_args(turn_id))
        );
        cmd.args(["app-server", "--stdio", "--forced-login-method", "chatgpt"]);
        for flag in OFF {
            cmd.args(["--disable", flag]);
        }
        // Reported as enabled even so. It only selects how the disabled shell_tool would run,
        // and any command item ends the turn.
        cmd.args(["--disable", "unified_exec"]);
        cmd.args(["--enable", "skip_host_skill_discovery"]);
        for setting in [
            &table,
            "project_doc_max_bytes=0",
            "web_search=\"live\"",
            "approval_policy=\"never\"",
            "sandbox_mode=\"read-only\"",
            "model_provider=\"openai\"",
            "notify=[]",
            "history.persistence=\"none\"",
            &format!("developer_instructions={}", json!(SYSTEM)),
        ] {
            cmd.args(["-c", setting]);
        }
        let mut s = Self {
            p: Process::spawn(&mut cmd, cancel)?,
            seq: 0,
        };
        s.call(
            "initialize",
            json!({"clientInfo":{"name":"pimp","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}}),
        )?;
        s.write(json!({"method":"initialized"}))?;
        Ok(s)
    }
    fn write(&mut self, value: Value) -> Result<()> {
        let mut line = value.to_string();
        line.push('\n');
        self.p.write(line.as_bytes())
    }
    fn next(&mut self) -> Result<Value> {
        loop {
            let v = self.p.json()?;
            if !v.is_object() {
                return Err(Failure::Protocol);
            }
            if v.get("method").is_some() && v.get("id").is_some() {
                self.write(json!({"id":v["id"],"error":{"code":-32601,"message":"Denied"}}))?;
                continue;
            }
            return Ok(v);
        }
    }
    fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.seq += 1;
        let request = json!({"method":method,"id":self.seq,"params":params});
        if method == "turn/start" {
            let mut line = request.to_string();
            line.push('\n');
            self.p.write_turn_input(line.as_bytes(), true)?;
        } else {
            self.write(request)?;
        }
        loop {
            let mut v = self.next()?;
            if v["method"].is_string() {
                continue;
            }
            if v["id"] != self.seq {
                return Err(Failure::Protocol);
            }
            if let Some(error) = v.get("error") {
                let turning = matches!(method, "thread/start" | "thread/resume" | "turn/start");
                if turning {
                    let detail = &error["data"];
                    if let Some(known) = coded_failure(detail).or_else(|| coded_failure(error)) {
                        return Err(known);
                    }
                    if let Some(message) = error["message"].as_str() {
                        if method == "thread/resume" && process::lost(message) {
                            return Err(Failure::LostSession);
                        }
                        if process::refused_model(message) {
                            return Err(Failure::ModelUnavailable);
                        }
                    }
                }
                return Err(Failure::Program);
            }
            if !v["result"].is_object() {
                return Err(Failure::Protocol);
            }
            return Ok(v["result"].take());
        }
    }
    /// Every model the program lists, hidden ones included when it returns them.
    fn models(&mut self) -> Result<Vec<Value>> {
        let mut all = vec![];
        let mut cursor = Value::Null;
        for _ in 0..20 {
            let mut page = self.call("model/list", json!({"cursor":cursor}))?;
            let Value::Array(data) = page["data"].take() else {
                return Err(Failure::Protocol);
            };
            all.extend(data);
            cursor = page["nextCursor"].take();
            if cursor.is_null() {
                return Ok(all);
            }
        }
        Err(Failure::Protocol)
    }
    /// Refuse an unsafe setup. Returns the model set in the user's configuration.
    fn preflight(
        &mut self,
        programs: &Programs,
        cwd: &Path,
        turn_id: Option<&str>,
    ) -> Result<Option<String>> {
        let account = self.call("account/read", json!({"refreshToken":false}))?;
        if account["account"]["type"] != "chatgpt" {
            return Err(Failure::NotSignedIn);
        }
        let result = self.call("config/read", json!({"cwd":cwd,"excludeOrigins":true}))?;
        let config = &result["config"];
        let servers = config["mcp_servers"].as_object().ok_or(Failure::Unsafe)?;
        let mut expected = json!({"command":programs.mcp,"args":programs.mcp_args(turn_id),
            "default_tools_approval_mode":"approve","required":true});
        // Defaults that Codex fills in. Any other setting is refused.
        let defaults = json!({"environment_id":"local","enabled":true,"tool_timeout_sec":null});
        for (key, value) in defaults.as_object().unwrap() {
            if servers["pimp"].get(key).is_some() {
                expected[key] = value.clone();
            }
        }
        if servers.len() != 1
            || servers.get("pimp") != Some(&expected)
            || config["developer_instructions"] != SYSTEM
            || config["project_doc_max_bytes"] != 0
            || config["web_search"] != "live"
            || config["model_provider"] != "openai"
            || config["notify"] != json!([])
            || [
                "instructions",
                "model_instructions_file",
                "compact_prompt",
                "experimental_compact_prompt_file",
                "openai_base_url",
            ]
            .iter()
            .any(|k| !config[k].is_null())
            || !(config["chatgpt_base_url"].is_null()
                || config["chatgpt_base_url"] == "https://chatgpt.com/backend-api/")
            || config["model_providers"].get("openai").is_some()
        {
            return Err(Failure::Unsafe);
        }
        Ok(config["model"].as_str().map(String::from))
    }
    fn features(&mut self, id: Option<Uuid>) -> Result<()> {
        let mut names = OFF.to_vec();
        names.push("skip_host_skill_discovery");
        let list = self.call(
            "experimentalFeature/list",
            json!({"threadId":id,"names":names,"limit":100}),
        )?;
        let data = list["data"].as_array().ok_or(Failure::Unsafe)?;
        if !list["nextCursor"].is_null()
            || data.len() != names.len()
            || !names.iter().all(|&name| {
                data.iter().any(|f| {
                    f["name"] == name
                        && f["stage"] != "removed"
                        && f["enabled"] == (name == "skip_host_skill_discovery")
                })
            })
        {
            return Err(Failure::Unsafe);
        }
        Ok(())
    }
    fn inventory(&mut self, id: Uuid) -> Result<()> {
        let list = self.call(
            "mcpServerStatus/list",
            json!({"threadId":id,"detail":"full"}),
        )?;
        let data = list["data"].as_array().ok_or(Failure::Unsafe)?;
        if !list["nextCursor"].is_null()
            || data.len() != 1
            || data[0]["name"] != "pimp"
            || data[0]["runtimeStatus"] != "connected"
            || !data[0]["toolsError"].is_null()
            || !data[0]["tools"]
                .as_object()
                .is_some_and(|tools| !tools.is_empty())
        {
            return Err(Failure::Unsafe);
        }
        Ok(())
    }
}

pub(super) fn probe(programs: &Programs, cancel: &AtomicBool) -> Result<()> {
    let mut s = Server::connect(programs, &programs.work, cancel, None)?;
    s.preflight(programs, &programs.work, None)?;
    s.features(None)
}
pub(super) fn choices(programs: &Programs, cancel: &AtomicBool) -> Result<Vec<Choice>> {
    programs.validate()?;
    let mut s = Server::connect(programs, &programs.work, cancel, None)?;
    s.preflight(programs, &programs.work, None)?;
    s.models()?
        .iter()
        .filter(|model| model["hidden"] != true)
        .map(|model| {
            Ok(Choice {
                id: string(&model["model"])?.into(),
                name: string(&model["displayName"])?.into(),
            })
        })
        .collect()
}
pub(super) fn delete(programs: &Programs, id: Uuid) -> Result<()> {
    programs.validate()?;
    let mut s = Server::connect(programs, &programs.work, &NEVER, None)?;
    s.call("thread/delete", json!({"threadId":id}))?;
    Ok(())
}

fn coded_failure(error: &Value) -> Option<Failure> {
    let info = &error["codexErrorInfo"];
    if attachments::file_error(error)
        || attachments::file_error(info)
        || info
            .as_object()
            .is_some_and(|fields| fields.values().any(attachments::file_error))
    {
        return Some(Failure::FileRejected);
    }
    Some(match error["codexErrorInfo"].as_str()? {
        "usageLimitExceeded" => Failure::UsageLimit,
        "rateLimitExceeded" => Failure::RateLimited,
        "serverOverloaded" => Failure::ProviderOverloaded,
        "contextWindowExceeded" => Failure::ContextWindowExceeded,
        "unauthorized" => Failure::NotSignedIn,
        "modelNotFound" => Failure::ModelUnavailable,
        _ => return None,
    })
}

fn failure(error: &Value) -> Failure {
    coded_failure(error).unwrap_or_else(|| {
        if error["message"]
            .as_str()
            .is_some_and(process::refused_model)
        {
            Failure::ModelUnavailable
        } else {
            Failure::Program
        }
    })
}

pub(super) fn run(turn: &mut Turn, resume: Option<Uuid>, input: Vec<Value>) -> Result<()> {
    let programs = turn.programs;
    let cwd = programs.work.join(format!("codex-{}", turn.c.id));
    std::fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(&cwd)
        .map_err(|_| Failure::Unsafe)?;
    store::private(&cwd).map_err(|_| Failure::Unsafe)?;
    if std::fs::read_dir(&cwd)
        .map_err(|_| Failure::Unsafe)?
        .next()
        .is_some()
    {
        return Err(Failure::Unsafe);
    }
    let mut server = Server::connect(programs, &cwd, turn.cancel, turn.turn_id)?;
    let configured = server.preflight(programs, &cwd, turn.turn_id)?;
    let mut model = turn.model.to_owned();
    if model.is_empty() && turn.reset_model && resume.is_some() {
        // A resumed thread may keep its earlier model, so name the default.
        model = match configured {
            Some(model) if !model.is_empty() => model,
            _ => server
                .models()?
                .iter()
                .find(|model| model["isDefault"] == true)
                .and_then(|model| model["model"].as_str())
                .filter(|model| !model.is_empty())
                .ok_or(Failure::LostSession)?
                .into(),
        };
    }
    let mut params = json!({
        "cwd": cwd,
        "sandbox": "read-only",
        "approvalPolicy": "never",
        "useSearchMcp": false,
        "developerInstructions": SYSTEM,
        "modelProvider": "openai",
        "config": {"web_search":"live"}
    });
    if !model.is_empty() {
        params["model"] = json!(model);
    }
    let result = if let Some(id) = resume {
        params["threadId"] = json!(id);
        params["excludeTurns"] = json!(true);
        server.call("thread/resume", params)?
    } else {
        server.call("thread/start", params)?
    };
    turn.answered_by(&result["model"]);
    let id = uuid(&result["thread"]["id"])?;
    turn.session(id, resume)?;
    if result["sandbox"]["type"] != "readOnly"
        || result["sandbox"]
            .get("networkAccess")
            .is_some_and(|v| v != false)
        || result["approvalPolicy"] != "never"
        || result["modelProvider"] != "openai"
        || result
            .get("instructionSources")
            .is_some_and(|v| v != &json!([]))
    {
        return Err(Failure::Unsafe);
    }
    server.features(Some(id))?;
    server.inventory(id)?;
    let result = run_turn(turn, &mut server, id, input);
    if resume.is_none() && result == Err(Failure::ModelUnavailable) {
        server.p.timeout(Duration::from_secs(1));
        if server.call("thread/delete", json!({"threadId":id})).is_ok() {
            turn.c.sessions.pop();
        }
    }
    result
}

fn run_turn(turn: &mut Turn, server: &mut Server, id: Uuid, input: Vec<Value>) -> Result<()> {
    let response = server.call("turn/start", json!({"threadId":id,"input":input}))?;
    let turn_id = string(&response["turn"]["id"])?;
    server.p.begin_turn(INSTALLED_IDLE);
    let mut message_start = 0;
    let mut streamed = HashMap::<String, String>::new();
    loop {
        let v = server.next()?;
        let p = &v["params"];
        let method = string(&v["method"])?;
        if p["threadId"] != id.to_string() {
            continue;
        }
        if method == "turn/completed" {
            if p["turn"]["id"] != turn_id {
                return Err(Failure::Protocol);
            }
            return if p["turn"]["status"] == "completed" {
                Ok(())
            } else {
                Err(failure(&p["turn"]["error"]))
            };
        }
        if p["turnId"] != turn_id {
            continue;
        }
        match method {
            "item/agentMessage/delta" => {
                let text = string(&p["delta"])?;
                streamed
                    .entry(string(&p["itemId"])?.into())
                    .or_default()
                    .push_str(text);
                turn.delta(text)?;
            }
            "item/started" | "item/completed" => {
                let item = &p["item"];
                let key = string(&item["id"])?;
                let done = method == "item/completed";
                match string(&item["type"])? {
                    "agentMessage" => {
                        if !done {
                            message_start = turn.answer().text.len();
                            turn.new_paragraph = true;
                            if !item["phase"].is_null() {
                                turn.candidate = None;
                                if item["phase"] == "commentary" {
                                    turn.open_note(message_start);
                                }
                            }
                        } else {
                            if item["phase"] == "commentary" && turn.candidate.is_some() {
                                turn.open_note(message_start);
                            }
                            let prefix = streamed.remove(key).unwrap_or_default();
                            if let Some(tail) = string(&item["text"])?.strip_prefix(&prefix) {
                                turn.delta(tail)?;
                            }
                            turn.close_note();
                            message_start = turn.answer().text.len();
                            if turn.candidate.is_none() || !item["phase"].is_null() {
                                turn.candidate = Some(message_start);
                            }
                        }
                    }
                    "mcpToolCall" | "webSearch" => {
                        let name = if item["type"] == "webSearch" {
                            "WebSearch"
                        } else {
                            if item["server"] != "pimp" {
                                return Err(Failure::Unsafe);
                            }
                            string(&item["tool"])?
                        };
                        turn.start(key, name)?;
                        if let Some(args) = item.get("arguments") {
                            turn.arguments(key, args);
                        }
                        if done {
                            turn.finish(
                                key,
                                item["status"] == "failed"
                                    || item["result"]["isError"] == true
                                    || ((asking(name) || proposing(name))
                                        && (item["status"] != "completed"
                                            || !item["error"].is_null())),
                            )?;
                        }
                    }
                    "contextCompaction" if done => turn.installed_compaction(),
                    "userMessage" | "reasoning" | "plan" | "contextCompaction" => {}
                    _ => return Err(Failure::Unsafe),
                }
            }
            "error" if p["willRetry"] == true => (turn.on_event)(Event::Notice(Notice::Retrying)),
            "error" => return Err(failure(&p["error"])),
            "model/rerouted" => turn.answered_by(&p["toModel"]),
            _ => {}
        }
    }
}
