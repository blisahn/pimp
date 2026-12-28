use super::*;
use std::process::Command;

pub(super) struct Mcp<'a> {
    process: Process<'a>,
    tools: Vec<Value>,
    next: u64,
}

impl<'a> Mcp<'a> {
    pub fn start(
        programs: &Programs,
        cancel: &'a AtomicBool,
        turn_id: Option<&str>,
    ) -> Result<Self> {
        let mut command = Command::new(&programs.mcp);
        command
            .env_clear()
            .current_dir(&programs.work)
            .args(programs.mcp_args(turn_id));
        let mut mcp = Self {
            process: Process::spawn(&mut command, cancel)?,
            tools: vec![],
            next: 1,
        };
        let init = mcp.request(
            "initialize",
            json!({
                "protocolVersion":"2025-11-25", "capabilities":{},
                "clientInfo":{"name":"pimp-chat","version":env!("CARGO_PKG_VERSION")}
            }),
        )?;
        if !init["capabilities"]["tools"].is_object() {
            return Err(Failure::Protocol);
        }
        mcp.write(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
        let mut params = json!({});
        let mut cursors = HashSet::new();
        loop {
            let page = mcp.request("tools/list", params)?;
            let tools = page["tools"].as_array().ok_or(Failure::Protocol)?;
            for tool in tools {
                if tool["name"].as_str().is_none_or(str::is_empty)
                    || !tool["inputSchema"].is_object()
                {
                    return Err(Failure::Protocol);
                }
            }
            mcp.tools.extend(tools.iter().cloned());
            match page["nextCursor"].as_str() {
                Some(cursor) if cursors.len() < 30 && cursors.insert(cursor.to_owned()) => {
                    params = json!({"cursor":cursor});
                }
                Some(_) => return Err(Failure::Protocol),
                None => break,
            }
        }
        mcp.tools
            .sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        if mcp
            .tools
            .windows(2)
            .any(|pair| pair[0]["name"] == pair[1]["name"])
        {
            return Err(Failure::Protocol);
        }
        Ok(mcp)
    }

    pub fn provider_tools(&self, provider: Provider) -> Vec<Value> {
        self.tools.iter().map(|tool| {
            let description = tool["description"].as_str().unwrap_or_default();
            match provider {
                Provider::OpenAi => json!({
                    "type":"function", "name":tool["name"], "description":description,
                    "parameters":tool["inputSchema"], "strict":false
                }),
                Provider::Anthropic => json!({
                    "name":tool["name"], "description":description, "input_schema":tool["inputSchema"]
                }),
            }
        }).collect()
    }

    pub fn read_only(&self, name: &str) -> bool {
        self.tools
            .iter()
            .any(|tool| tool["name"] == name && tool["annotations"]["readOnlyHint"] == true)
    }

    pub fn call(&mut self, provider: Provider, call: &Call) -> Result<(Value, bool, bool)> {
        let result = if !self.tools.iter().any(|tool| tool["name"] == call.name) {
            (provider.error_result(&call.id, "unknown tool"), true, false)
        } else if let Some(args) = &call.arguments {
            let result = self.request("tools/call", json!({"name":call.name,"arguments":args}))?;
            let failed = result["isError"] == true;
            (
                provider.result(&call.id, &result.to_string(), failed),
                failed,
                true,
            )
        } else {
            (
                provider.error_result(&call.id, "arguments must be a JSON object"),
                true,
                false,
            )
        };
        Ok(result)
    }

    fn write(&mut self, value: &Value) -> Result<()> {
        let mut line = serde_json::to_vec(value).map_err(|_| Failure::Protocol)?;
        line.push(b'\n');
        self.process.write(&line)
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.next;
        self.next += 1;
        self.process.timeout(Duration::from_secs(30));
        self.write(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        loop {
            let mut response = self.process.json()?;
            if response["jsonrpc"] != "2.0" {
                return Err(Failure::Protocol);
            }
            if response.get("id").is_none() && response["method"].is_string() {
                continue;
            }
            if response["id"] != id {
                return Err(Failure::Protocol);
            }
            if let Some(error) = response.get_mut("error") {
                return Ok(json!({"isError":true,"rpcError":error.take()}));
            }
            return response
                .get_mut("result")
                .map(Value::take)
                .ok_or(Failure::Protocol);
        }
    }
}
