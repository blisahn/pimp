use super::*;

pub(super) enum Stream {
    OpenAi(OpenAiStream),
    Anthropic(AnthropicStream),
}

pub(super) struct Reply {
    pub items: Vec<Value>,
    pub calls: Vec<Call>,
    pub display: Option<String>,
    pub end: Result<Next>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Next {
    Done,
    Tools,
    Continue,
}

pub(super) struct Call {
    pub id: String,
    pub name: String,
    pub arguments: Option<Value>,
}

impl Call {
    fn new(item: &Value, provider: Provider) -> Result<Self> {
        let (id, arguments) = match provider {
            Provider::OpenAi => (
                "call_id",
                item["arguments"]
                    .as_str()
                    .and_then(|s| serde_json::from_str(s).ok()),
            ),
            Provider::Anthropic => ("id", Some(item["input"].clone())),
        };
        Ok(Self {
            id: string(&item[id])?.into(),
            name: string(&item["name"])?.into(),
            arguments: arguments.filter(|args| {
                args.is_object()
                    && within_depth(args, JSON_DEPTH)
                    && !(item["name"] == "propose_memory"
                        && item["status"]
                            .as_str()
                            .is_some_and(|status| status != "completed"))
            }),
        })
    }
}

impl Stream {
    pub fn new(provider: Provider) -> Self {
        match provider {
            Provider::OpenAi => Self::OpenAi(OpenAiStream::default()),
            Provider::Anthropic => Self::Anthropic(AnthropicStream::default()),
        }
    }

    pub fn event(
        &mut self,
        event: &str,
        value: &Value,
        turn: &mut Turn<'_>,
    ) -> Result<Option<Reply>> {
        match self {
            Self::OpenAi(stream) => stream.event(event, value, turn),
            Self::Anthropic(stream) => stream.event(event, value, turn),
        }
    }
}

#[derive(Default)]
pub(super) struct OpenAiStream {
    searches: HashSet<String>,
    opaque: HashMap<String, Value>,
    arguments: HashMap<String, String>,
}

impl OpenAiStream {
    fn event(&mut self, event: &str, value: &Value, turn: &mut Turn<'_>) -> Result<Option<Reply>> {
        let item = &value["item"];
        if matches!(
            event,
            "response.output_item.added" | "response.output_item.done"
        ) && !matches!(
            item["type"].as_str(),
            Some("message" | "reasoning" | "compaction" | "function_call")
        ) {
            turn.external_tool = true;
        }
        match event {
            "response.function_call_arguments.delta" => {
                if let (Some(id), Some(delta)) =
                    (value["item_id"].as_str(), value["delta"].as_str())
                {
                    self.arguments.entry(id.into()).or_default().push_str(delta);
                }
            }
            "response.function_call_arguments.done" => {
                if let (Some(id), Some(args)) =
                    (value["item_id"].as_str(), value["arguments"].as_str())
                {
                    self.arguments.insert(id.into(), args.into());
                }
            }
            "response.created" => turn.answered_by(&value["response"]["model"]),
            "response.output_item.added" if item["type"] == "message" => turn.new_paragraph = true,
            "response.output_text.delta" | "response.refusal.delta" => {
                turn.delta(string(&value["delta"])?)?
            }
            "response.output_item.added" if item["type"] == "web_search_call" => {
                let id = string(&item["id"])?;
                if self.searches.insert(id.into()) {
                    turn.start(id, "web_search")?;
                }
            }
            "response.output_item.done" if item["type"] == "web_search_call" => {
                let id = string(&item["id"])?;
                if self.searches.insert(id.into()) {
                    turn.start(id, "web_search")?;
                }
                turn.finish(id, item["status"] != "completed")?;
            }
            "response.output_item.done"
                if matches!(item["type"].as_str(), Some("reasoning" | "compaction")) =>
            {
                if let Some(id) = item["id"].as_str() {
                    self.opaque.insert(id.into(), item.clone());
                }
            }
            "response.completed" | "response.incomplete" => {
                let response = &value["response"];
                turn.answered_by(&response["model"]);
                let mut items = response["output"]
                    .as_array()
                    .ok_or(Failure::Protocol)?
                    .clone();
                for item in &mut items {
                    if item["type"] == "function_call"
                        && (item["name"] == "ask_user" || item["name"] == "propose_memory")
                        && item["arguments"].as_str().is_none_or(str::is_empty)
                        && let Some(args) =
                            item["id"].as_str().and_then(|id| self.arguments.remove(id))
                    {
                        item["arguments"] = args.into();
                    }
                    if item["encrypted_content"].is_null()
                        && let Some(done) =
                            item["id"].as_str().and_then(|id| self.opaque.remove(id))
                    {
                        *item = done;
                    }
                }
                let cut_off = event == "response.incomplete"
                    || response["status"] == "incomplete"
                    || items.iter().any(|v| {
                        v["type"] == "function_call"
                            && matches!(v["status"].as_str(), Some("incomplete" | "in_progress"))
                    });
                let mut display = Vec::new();
                let mut calls = Vec::new();
                let mut refused = false;
                for item in &items {
                    match item["type"].as_str() {
                        Some("function_call") if !cut_off => {
                            calls.push(Call::new(item, Provider::OpenAi)?);
                        }
                        Some("web_search_call") => {
                            let id = string(&item["id"])?;
                            // Terminal-only events still carry the search item.
                            if self.searches.insert(id.into()) {
                                turn.start(id, "web_search")?;
                            }
                            turn.finish(id, item["status"] != "completed")?;
                        }
                        Some("message") => {
                            let mut message = String::new();
                            for part in item["content"].as_array().ok_or(Failure::Protocol)? {
                                match part["type"].as_str() {
                                    Some("output_text") => message.push_str(&citations(part)?),
                                    Some("refusal") => {
                                        refused = true;
                                        message.push_str(string(&part["refusal"])?);
                                    }
                                    _ => {}
                                }
                            }
                            if !message.is_empty() {
                                display.push(message);
                            }
                        }
                        Some("reasoning" | "compaction") => {}
                        _ => turn.external_tool = true,
                    }
                }
                let end = if refused || response["incomplete_details"]["reason"] == "content_filter"
                {
                    Err(Failure::Refused)
                } else if cut_off {
                    Err(Failure::AnswerCutOff)
                } else if calls.is_empty() {
                    Ok(Next::Done)
                } else {
                    Ok(Next::Tools)
                };
                return Ok(Some(Reply {
                    items,
                    calls,
                    display: Some(display.join("\n\n")),
                    end,
                }));
            }
            _ => {}
        }
        Ok(None)
    }
}

#[derive(Default)]
pub(super) struct AnthropicStream {
    blocks: Vec<Value>,
    open: Option<(usize, String)>,
    stop: Option<String>,
    started: bool,
    incomplete: bool,
}

impl AnthropicStream {
    fn event(&mut self, event: &str, value: &Value, turn: &mut Turn<'_>) -> Result<Option<Reply>> {
        let index = || {
            value["index"]
                .as_u64()
                .ok_or(Failure::Protocol)
                .map(|i| i as usize)
        };
        match event {
            "message_start" if !self.started => {
                self.started = true;
                turn.answered_by(&value["message"]["model"]);
            }
            "content_block_start" if self.started && self.open.is_none() && self.stop.is_none() => {
                let block = &value["content_block"];
                let index = index()?;
                if index != self.blocks.len() {
                    return Err(Failure::Protocol);
                }
                match string(&block["type"])? {
                    "text" => turn.delta(string(&block["text"])?)?,
                    "server_tool_use" if block["name"] == "web_search" => {
                        turn.start(string(&block["id"])?, "web_search")?;
                    }
                    "web_search_tool_result" => {
                        turn.external_tool = true;
                        turn.finish(string(&block["tool_use_id"])?, !block["content"].is_array())?;
                    }
                    "tool_use" | "thinking" | "redacted_thinking" | "compaction" => {}
                    _ => turn.external_tool = true,
                }
                self.blocks.push(block.clone());
                self.open = Some((index, String::new()));
            }
            "content_block_delta" => {
                let (open, input) = self.open.as_mut().ok_or(Failure::Protocol)?;
                if *open != index()? {
                    return Err(Failure::Protocol);
                }
                let block = &mut self.blocks[*open];
                let delta = &value["delta"];
                match string(&delta["type"])? {
                    "text_delta" => {
                        let text = string(&delta["text"])?;
                        append(block, "text", text);
                        turn.delta(text)?;
                    }
                    "input_json_delta" => input.push_str(string(&delta["partial_json"])?),
                    "thinking_delta" => append(block, "thinking", string(&delta["thinking"])?),
                    "signature_delta" => append(block, "signature", string(&delta["signature"])?),
                    "compaction_delta" => {
                        for field in ["content", "encrypted_content", "signature", "tool_changes"] {
                            if let Some(value) = delta.get(field) {
                                block[field] = value.clone();
                            }
                        }
                    }
                    "citations_delta" => {
                        let mut citations =
                            block["citations"].as_array().cloned().unwrap_or_default();
                        citations.push(delta.get("citation").ok_or(Failure::Protocol)?.clone());
                        block["citations"] = json!(citations);
                    }
                    _ => return Err(Failure::Protocol),
                }
            }
            "content_block_stop" => {
                let (open, input) = self.open.take().ok_or(Failure::Protocol)?;
                if open != index()? {
                    return Err(Failure::Protocol);
                }
                self.incomplete |= value["incomplete"] == true;
                let mut links = Vec::new();
                for citation in self.blocks[open]["citations"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    if let Some(link) = citation["url"]
                        .as_str()
                        .and_then(|url| link(&citation["title"], url))
                        && !links.contains(&link)
                    {
                        links.push(link);
                    }
                }
                turn.delta(&links.concat())?;
                if !input.is_empty() {
                    self.blocks[open]["input"] =
                        serde_json::from_str(&input).unwrap_or(Value::Null);
                }
            }
            "message_delta" if self.started && self.open.is_none() => {
                if let Some(stop) = value["delta"]["stop_reason"].as_str() {
                    self.stop = Some(stop.into());
                }
            }
            "message_stop" if self.started && self.open.is_none() => return self.reply().map(Some),
            "message_start" | "content_block_start" | "message_delta" | "message_stop" => {
                return Err(Failure::Protocol);
            }
            _ => {}
        }
        Ok(None)
    }

    fn reply(&mut self) -> Result<Reply> {
        let mut blocks = std::mem::take(&mut self.blocks);
        // The provider returns empty text blocks but does not accept them back.
        blocks.retain(|block| block["type"] != "text" || block["text"] != "");
        let mut calls = Vec::new();
        let end = match self.stop.as_deref().ok_or(Failure::Protocol)? {
            "refusal" => Err(Failure::Refused),
            "model_context_window_exceeded" => Err(Failure::ContextWindowExceeded),
            "max_tokens" => Err(Failure::AnswerCutOff),
            _ if self.incomplete => Err(Failure::AnswerCutOff),
            "end_turn" | "stop_sequence" => Ok(Next::Done),
            "tool_use" => {
                for block in blocks.iter_mut().filter(|b| b["type"] == "tool_use") {
                    let call = Call::new(block, Provider::Anthropic)?;
                    // If the provider sent malformed arguments, echo a valid placeholder with the error.
                    if call.arguments.is_none() {
                        block["input"] = json!({});
                    }
                    calls.push(call);
                }
                if calls.is_empty() {
                    Err(Failure::Protocol)
                } else {
                    Ok(Next::Tools)
                }
            }
            "pause_turn" | "compaction" => Ok(Next::Continue),
            _ => Err(Failure::UnknownStopReason),
        };
        Ok(Reply {
            items: vec![json!({"role":"assistant", "content":blocks})],
            calls,
            display: None,
            end,
        })
    }
}

fn append(block: &mut Value, field: &str, tail: &str) {
    let mut text = block[field].take().as_str().unwrap_or_default().to_owned();
    text.push_str(tail);
    block[field] = Value::String(text);
}

fn citations(part: &Value) -> Result<String> {
    use std::fmt::Write;
    let text = string(&part["text"])?;
    let mut links = Vec::new();
    for annotation in part["annotations"].as_array().into_iter().flatten() {
        if annotation["type"] != "url_citation" {
            continue;
        }
        let (Some(end), Some(raw)) = (annotation["end_index"].as_u64(), annotation["url"].as_str())
        else {
            continue;
        };
        let Some(link) = link(&annotation["title"], raw) else {
            continue;
        };
        links.push((end, link));
    }
    links.sort_by_key(|(end, _)| *end);
    let mut rendered = String::new();
    let mut links = links.into_iter().peekable();
    for (index, character) in text.chars().enumerate() {
        rendered.push(character);
        while links
            .peek()
            .is_some_and(|(end, _)| *end <= index as u64 + 1)
        {
            rendered.write_str(&links.next().unwrap().1).unwrap();
        }
    }
    Ok(rendered)
}

/// A Markdown link that neither the title nor the address can break out of.
fn link(title: &Value, raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let title = title.as_str().filter(|s| !s.is_empty()).unwrap_or("Source");
    let title: String = title
        .chars()
        .flat_map(|c| {
            if c.is_control() {
                vec![' ']
            } else if c.is_ascii_punctuation() {
                vec!['\\', c]
            } else {
                vec![c]
            }
        })
        .collect();
    let url = url
        .as_str()
        .replace('(', "%28")
        .replace(')', "%29")
        .replace('<', "%3C")
        .replace('>', "%3E")
        .replace('\\', "%5C")
        .replace('&', "&amp;");
    Some(format!(" [{title}](<{url}>)"))
}
