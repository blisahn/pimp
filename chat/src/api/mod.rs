mod http;
mod mcp;
mod stream;
#[cfg(test)]
mod tests;

use super::*;
use http::{Http, RequestError};
use mcp::Mcp;
use std::{collections::HashSet, sync::atomic::Ordering};
use stream::{Call, Next, Reply, Stream};

const REQUEST_LIMIT: usize = 30;
const JSON_DEPTH: usize = 64;
const INTERRUPTED: &str = "interrupted, outcome unknown, read the data again";
const ATTACHMENT_REF: &str = "pimp_attachment";

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Provider {
    OpenAi,
    Anthropic,
}

impl Provider {
    fn wire(self) -> Wire {
        match self {
            Self::OpenAi => Wire::OpenAi,
            Self::Anthropic => Wire::Anthropic,
        }
    }

    pub fn from_backend(backend: Backend) -> Option<Self> {
        match backend {
            Backend::OpenAiApi => Some(Self::OpenAi),
            Backend::AnthropicApi => Some(Self::Anthropic),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::OpenAi => "openai",
            Self::Anthropic => "anthropic",
        }
    }

    pub fn model(self, chosen: &str) -> &str {
        if !chosen.is_empty() {
            return chosen;
        }
        let backend = match self {
            Self::OpenAi => Backend::OpenAiApi,
            Self::Anthropic => Backend::AnthropicApi,
        };
        models::default_model(backend)
    }

    fn base(self) -> &'static str {
        match self {
            Self::OpenAi => "https://api.openai.com/v1",
            Self::Anthropic => "https://api.anthropic.com/v1",
        }
    }

    fn endpoint(self) -> &'static str {
        match self {
            Self::OpenAi => "responses",
            Self::Anthropic => "messages",
        }
    }

    fn result(self, id: &str, content: &str, failed: bool) -> Value {
        match self {
            Self::OpenAi => json!({"type":"function_call_output","call_id":id,"output":content}),
            Self::Anthropic => {
                json!({"type":"tool_result","tool_use_id":id,"content":content,"is_error":failed})
            }
        }
    }

    fn error_result(self, id: &str, message: &str) -> Value {
        self.result(
            id,
            &json!({"isError":true,"content":[{"type":"text","text":message}]}).to_string(),
            true,
        )
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Session {
    provider: Provider,
    model: String,
    system: String,
    tools: Vec<Value>,
    items: Vec<Value>,
    pending: Vec<String>,
    /// Display message count at the last raw user item.
    seen: usize,
    /// Display bytes already represented by complete provider replies.
    visible: usize,
    /// Index of the current, still unsent Anthropic tool-result batch.
    results: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    memory: Option<MemoryReceipt>,
    // An unconfirmed list remains in the replayed request, so the next one must supersede it.
    #[serde(default)]
    memory_pending: bool,
}

impl Session {
    pub fn valid(&self, messages: &[Message]) -> bool {
        self.seen > 0
            && self.seen.is_multiple_of(2)
            && messages.get(self.seen - 1).is_some_and(|m| {
                Provider::from_backend(m.backend.unwrap_or(Backend::Codex)) == Some(self.provider)
                    && m.text.is_char_boundary(self.visible)
            })
            && self.results.is_none_or(|index| {
                Some(index) == self.items.len().checked_sub(1)
                    && self.provider == Provider::Anthropic
                    && self
                        .items
                        .get(index)
                        .is_some_and(|item| item["content"].is_array())
            })
            && Self::referenced_files(&self.items).all(|reference| {
                uuid(&reference["id"]).is_ok_and(|id| {
                    messages
                        .iter()
                        .any(|message| message.attachments.iter().any(|file| file.id == id))
                })
            })
    }

    fn request(&self) -> Value {
        match self.provider {
            Provider::OpenAi => json!({
                "model": self.model,
                "instructions": self.system,
                "tools": self.tools,
                "input": self.items,
                "stream": true,
                "store": false,
                "include": ["reasoning.encrypted_content"],
                "reasoning": {"effort":"medium"},
                "context_management": [{"type":"compaction","compact_threshold":100000}]
            }),
            Provider::Anthropic => json!({
                "model": self.model,
                "system": self.system,
                "tools": self.tools,
                "messages": self.items,
                "stream": true,
                "max_tokens": 32000,
                "cache_control": {"type":"ephemeral"},
                "thinking": {"type":"adaptive","block_binding":{"prefix_mismatch_behavior":"drop_block"}},
                "output_config": {"effort":"medium"},
                "context_management": {"edits":[{"type":"compact_20260112"}]}
            }),
        }
    }

    fn referenced_files(items: &[Value]) -> impl Iterator<Item = &Value> {
        items
            .iter()
            .filter(|item| item["role"] == "user")
            .filter_map(|item| item["content"].as_array())
            .flatten()
            .filter(|item| item["type"] == ATTACHMENT_REF)
    }

    pub(super) fn remove_files(&mut self, mut remove: impl FnMut(Uuid) -> bool) {
        for item in &mut self.items {
            if item["role"] == "user"
                && let Some(content) = item["content"].as_array_mut()
            {
                content.retain(|block| {
                    block["type"] != ATTACHMENT_REF || !uuid(&block["id"]).is_ok_and(&mut remove)
                });
            }
        }
    }

    fn file_budget(&self, files: &HashMap<Uuid, &Attachment>) -> Result<Budget> {
        let mut budget = Budget::API;
        for reference in Self::referenced_files(&self.items) {
            let file = files
                .get(&uuid(&reference["id"])?)
                .ok_or(Failure::Protocol)?;
            budget.take(file).map_err(|_| Failure::FileRejected)?;
        }
        Ok(budget)
    }

    fn request_with_files(&self, turn: &Turn<'_>) -> Result<(Value, BTreeSet<Uuid>)> {
        let files = attachment_index(turn.c);
        self.file_budget(&files)?;
        let mut body = self.request();
        let mut sent = BTreeSet::new();
        let field = if self.provider == Provider::OpenAi {
            "input"
        } else {
            "messages"
        };
        let wire = self.provider.wire();
        for item in body[field].as_array_mut().unwrap() {
            if item["role"] != "user" {
                continue;
            }
            let Some(content) = item["content"].as_array_mut() else {
                continue;
            };
            if !content.iter().any(|block| block["type"] == ATTACHMENT_REF) {
                continue;
            }
            let mut expanded = vec![];
            for block in std::mem::take(content) {
                if turn.cancel.load(Ordering::Relaxed) {
                    return Err(Failure::Cancelled);
                }
                if block["type"] == ATTACHMENT_REF {
                    let file = files.get(&uuid(&block["id"])?).ok_or(Failure::Protocol)?;
                    let (blocks, found) = turn.files.blocks(file, wire, &mut 0);
                    expanded.extend(blocks);
                    if found {
                        sent.insert(file.id);
                    }
                } else {
                    expanded.push(block);
                }
            }
            *content = expanded;
        }
        Ok((body, sent))
    }

    fn add_result(&mut self, value: Value) {
        self.pending.remove(0);
        if self.provider == Provider::OpenAi {
            self.items.push(value);
        } else if let Some(index) = self.results {
            self.items[index]["content"]
                .as_array_mut()
                .unwrap()
                .push(value);
        } else {
            self.results = Some(self.items.len());
            self.items.push(json!({"role":"user","content":[value]}));
        }
    }

    fn append_reply(&mut self, mut items: Vec<Value>, earlier_items: &mut bool) -> bool {
        let compacted = match self.provider {
            Provider::OpenAi => {
                if let Some(index) = items.iter().rposition(|v| v["type"] == "compaction") {
                    if !items[..index]
                        .iter()
                        .any(|item| item["type"] == "function_call")
                    {
                        self.items.clear();
                        *earlier_items = false;
                        items.drain(..index);
                    }
                    true
                } else {
                    false
                }
            }
            Provider::Anthropic => {
                let blocks = items[0]["content"].as_array_mut().unwrap();
                let mut searches = HashSet::new();
                let mut compacted = false;
                let mut keep_from = None;
                let mut client_call = false;
                for (index, block) in blocks.iter().enumerate() {
                    match block["type"].as_str() {
                        Some("tool_use") => client_call = true,
                        Some("server_tool_use") => {
                            searches.insert(&block["id"]);
                        }
                        Some("web_search_tool_result") => {
                            searches.remove(&block["tool_use_id"]);
                        }
                        Some("compaction")
                            if block["content"].is_string()
                                || block["encrypted_content"].is_string() =>
                        {
                            compacted = true;
                            if !client_call && searches.is_empty() {
                                keep_from = Some(index);
                            }
                        }
                        _ => {}
                    }
                }
                if let Some(index) = keep_from {
                    // A paused server tool in the prior prefix may still need its original call.
                    let mut earlier = HashSet::new();
                    for block in self
                        .items
                        .iter()
                        .filter_map(|v| v["content"].as_array())
                        .flatten()
                    {
                        match block["type"].as_str() {
                            Some("server_tool_use") => {
                                earlier.insert(&block["id"]);
                            }
                            Some("web_search_tool_result") => {
                                earlier.remove(&block["tool_use_id"]);
                            }
                            _ => {}
                        }
                    }
                    if earlier.is_empty() {
                        self.items.clear();
                        *earlier_items = false;
                        blocks.drain(..index);
                    }
                }
                compacted
            }
        };
        self.items.extend(items);
        compacted
    }
}

fn attachment_index(c: &Conversation) -> HashMap<Uuid, &Attachment> {
    c.messages
        .iter()
        .flat_map(|m| &m.attachments)
        .map(|file| (file.id, file))
        .collect()
}

pub(super) fn status(provider: Provider, cancel: &AtomicBool) -> Result<Status> {
    if cancel.load(Ordering::Relaxed) {
        return Err(Failure::Cancelled);
    }
    let http = match Http::new(provider) {
        Err(Failure::NoKey) => return Ok(Status::NoKey),
        other => other?,
    };
    for attempt in 0.. {
        match http.open(None, cancel) {
            Ok(_) => return Ok(Status::ApiReady),
            Err(e) if e.failure == Failure::KeyRejected => return Ok(Status::KeyRejected),
            Err(e) if e.failure == Failure::FileRejected => return Err(Failure::Protocol),
            Err(e) => match e.retry {
                Some(delay) if attempt < 2 => http.delay(backoff(delay, attempt), cancel)?,
                _ => return Err(e.failure),
            },
        }
    }
    unreachable!()
}

pub(super) fn run(turn: &mut Turn<'_>, provider: Provider) -> Result<()> {
    let http = Http::new(provider)?;
    let mut mcp = Mcp::start(turn.programs, turn.cancel, turn.turn_id)?;
    let mut tools = mcp.provider_tools(provider);
    tools.push(match provider {
        Provider::OpenAi => json!({"type":"web_search"}),
        Provider::Anthropic => json!({
            "type":"web_search_20260318", "name":"web_search",
            "allowed_callers":["direct"], "max_uses":8
        }),
    });
    let model = provider.model(turn.model).to_string();
    let mut earlier_items = prepare(turn, provider, &model, &tools, false)?;
    let mut remaining = REQUEST_LIMIT;
    let mut ran_tools = false;
    let mut restarted = false;
    loop {
        turn.new_paragraph = true;
        let start = turn.answer().text.len();
        turn.candidate = Some(start);
        let mut reply = match request(&http, turn, &mut remaining) {
            Err(error)
                if !ran_tools
                    && !restarted
                    && ((provider == Provider::OpenAi
                        && error.failure == Failure::EncryptedReasoningRejected)
                        || (error.rejected_history
                            && earlier_items
                            && !turn
                                .answer()
                                .steps
                                .iter()
                                .any(|step| step.tool == "web_search"))) =>
            {
                restarted = true;
                earlier_items = prepare(turn, provider, &model, &tools, true)?;
                continue;
            }
            Err(error) => return Err(error.failure),
            Ok(reply) => reply,
        };
        let next = checkpoint(turn, start, &mut reply, &mut earlier_items)?;
        match next {
            Next::Done => return Ok(()),
            Next::Continue => {}
            Next::Tools => {
                if remaining == 0 {
                    return Err(Failure::TooManySteps);
                }
                if run_tools(turn, provider, &mut mcp, &reply.calls, &mut ran_tools)? == Next::Done
                {
                    return Ok(());
                }
            }
        }
    }
}

fn run_tools(
    turn: &mut Turn,
    provider: Provider,
    mcp: &mut Mcp,
    calls: &[Call],
    ran_tools: &mut bool,
) -> Result<Next> {
    for call in calls {
        if turn.cancel.load(Ordering::Relaxed) {
            return Err(Failure::Cancelled);
        }
        *ran_tools |= run_tool(turn, provider, mcp, call)?;
    }
    Ok(if turn.answer().questions.is_empty() {
        Next::Continue
    } else {
        Next::Done
    })
}

fn run_tool(turn: &mut Turn, provider: Provider, mcp: &mut Mcp, call: &Call) -> Result<bool> {
    turn.start(&call.id, &call.name)?;
    let (value, failed, ran) = if !turn.answer().questions.is_empty() && !mcp.read_only(&call.name)
    {
        (
            provider.error_result(&call.id, "The user must answer first."),
            true,
            false,
        )
    } else {
        mcp.call(provider, call)?
    };
    turn.c.api.as_mut().unwrap().add_result(value);
    // The result is durable before the next call can start.
    if let Some(args) = &call.arguments {
        turn.arguments(&call.id, args);
    }
    turn.finish(&call.id, failed)?;
    Ok(ran)
}

fn prepare(
    turn: &mut Turn<'_>,
    provider: Provider,
    model: &str,
    tools: &[Value],
    restart: bool,
) -> Result<bool> {
    let past = turn.c.messages.len() - 2;
    if let Some(session) = &mut turn.c.api {
        // Older snapshots may still have references from a refused turn or from a retry.
        let mut latest = HashMap::new();
        for [message, reply] in turn.c.messages[..past].as_chunks::<2>().0 {
            let refused = matches!(
                reply.error,
                Some(Failure::FileRejected | Failure::ModelUnavailable)
            );
            for file in &message.attachments {
                latest.insert(file.id, refused);
            }
        }
        let mut seen = HashSet::new();
        session.remove_files(|id| {
            latest.get(&id) == Some(&true)
                || turn.c.rejected_history_files.contains(&id)
                || !seen.insert(id)
        });
    }
    let mut notice = false;
    let mut resume = !restart
        && turn.c.api.as_ref().is_some_and(|session| {
            let same_backend = turn.c.messages[session.seen..past]
                .iter()
                .filter_map(|message| message.backend)
                .all(|backend| Provider::from_backend(backend) == Some(provider));
            let same_config =
                session.model == model && session.system == SYSTEM && session.tools == tools;
            notice = same_backend && session.provider == provider && !same_config;
            same_backend && session.provider == provider && same_config
        });

    let mut history_budget = None;
    let mut existing = HashSet::new();
    if resume {
        let session = turn.c.api.as_ref().unwrap();
        existing.extend(
            Session::referenced_files(&session.items)
                .filter_map(|reference| uuid(&reference["id"]).ok()),
        );
        let files = attachment_index(turn.c);
        let allowed = session.file_budget(&files).and_then(|mut budget| {
            for file in turn.current_files() {
                if !existing.contains(&file.id) {
                    budget.take(file).map_err(|_| Failure::FileRejected)?;
                }
            }
            Ok(())
        });
        match allowed {
            Ok(_)
                if turn.c.messages[session.seen..past]
                    .iter()
                    .any(|m| !m.attachments.is_empty()) =>
            {
                resume = false;
                notice = true;
            }
            Ok(_) => {}
            Err(Failure::FileRejected) => {
                resume = false;
                notice = true;
                let mut remaining = Budget::API;
                for file in turn.current_files() {
                    remaining.take(file).map_err(|_| Failure::FileRejected)?;
                }
                remaining.bytes /= 2;
                remaining.pages /= 2;
                history_budget = Some(remaining);
            }
            Err(error) => return Err(error),
        }
    }
    let (mut files, omitted) = turn.message_files(!resume, history_budget)?;
    if resume {
        files.retain(|file| !existing.contains(&file.id));
    }
    let previous = turn.c.api.as_ref().filter(|_| resume);
    turn.memory_sent = turn.include_memory(
        previous.and_then(|session| session.memory.as_ref()),
        previous.is_some_and(|session| session.memory_pending),
    );
    let mut prompt = turn.prompt(!resume);
    prompt.push_str(&omitted);
    if resume {
        let session = turn.c.api.as_mut().unwrap();
        let previous = &turn.c.messages[session.seen - 1];
        let fragment = &previous.text[session.visible..];
        let mut prefix = String::new();
        if let Some(error) = turn.c.messages[past - 1].error {
            let code = json!(error);
            prefix.push_str(&format!(
                "The previous request ended unfinished ({}); do not continue it unless the user asks again.\n",
                code.as_str().unwrap()
            ));
        }
        if !fragment.is_empty() {
            prefix.push_str(&format!(
                "Quoted partial reply shown to the user: {}\n",
                json!(fragment)
            ));
        }
        for pair in turn.c.messages[session.seen..past].as_chunks::<2>().0 {
            let pair = pair.each_ref().map(Message::history);
            prefix.push_str(&format!("Quoted unsubmitted turn: {}\n", json!(pair)));
        }
        prompt.insert_str(0, &prefix);
        while let Some(id) = session.pending.first() {
            let value = provider.error_result(id, INTERRUPTED);
            session.add_result(value);
        }
    } else {
        turn.c.api = Some(Session {
            provider,
            model: model.into(),
            system: SYSTEM.into(),
            tools: tools.into(),
            items: vec![],
            pending: vec![],
            seen: 0,
            visible: 0,
            results: None,
            memory: None,
            memory_pending: false,
        });
    }

    let seen = turn.c.messages.len();
    let session = turn.c.api.as_mut().unwrap();
    let references = files
        .iter()
        .map(|file| json!({"type":ATTACHMENT_REF,"id":file.id}));
    // A question ends on tool results. Keep Anthropic's results and the next
    // user text in one user message, with all results before the text.
    if let Some(index) = session.results
        && !turn.c.messages[session.seen - 1].questions.is_empty()
    {
        let content = session.items[index]["content"].as_array_mut().unwrap();
        content.extend(references);
        content.push(provider.wire().text(prompt));
    } else if files.is_empty() {
        session.items.push(json!({"role":"user","content":prompt}));
    } else {
        let mut content: Vec<_> = references.collect();
        content.push(provider.wire().text(prompt));
        session.items.push(json!({"role":"user","content":content}));
    }
    session.memory_pending = turn.memory_sent;
    session.seen = seen;
    session.visible = 0;
    session.results = None;
    turn.save()?;
    if restart || notice {
        turn.notice(Notice::ApiSessionRestarted);
    }
    Ok(resume)
}

fn backoff(server: Duration, attempt: u32) -> Duration {
    server.max(Duration::from_millis(250 * (1 << attempt)))
}

fn request(
    http: &Http,
    turn: &mut Turn<'_>,
    remaining: &mut usize,
) -> std::result::Result<Reply, RequestError> {
    let (body, sent) = turn.c.api.as_ref().unwrap().request_with_files(turn)?;
    turn.sent_files = sent;
    for attempt in 0.. {
        if *remaining == 0 {
            return Err(Failure::TooManySteps.into());
        }
        *remaining -= 1;
        let answer = http
            .open(Some(&body), turn.cancel)
            .and_then(|response| http.receive(response, turn));
        match answer {
            Ok(reply) => return Ok(reply),
            Err(error) => match error.retry {
                Some(delay) if attempt < 2 && *remaining > 0 => {
                    (turn.on_event)(Event::Notice(Notice::Retrying));
                    http.delay(backoff(delay, attempt), turn.cancel)?;
                }
                _ => return Err(error),
            },
        }
    }
    unreachable!()
}

fn checkpoint(
    turn: &mut Turn<'_>,
    start: usize,
    reply: &mut Reply,
    earlier_items: &mut bool,
) -> Result<Next> {
    if Session::referenced_files(&reply.items).next().is_some() {
        return Err(Failure::Protocol);
    }
    let correction = if let Some(display) = &reply.display {
        let text = &mut turn.answer().text;
        let separator = if start > 0 && !display.is_empty() {
            "\n\n"
        } else {
            ""
        };
        let corrected = format!("{}{separator}{display}", &text[..start]);
        if corrected != *text {
            let at = text[..start].encode_utf16().count();
            let answer = turn.answer();
            answer.text = corrected;
            for step in &mut answer.steps {
                step.at = step.at.min(at);
            }
            answer.notes.retain(|note| note.from < at);
            let event = Event::TextReplaced(
                answer.text.clone(),
                answer.steps.clone(),
                answer.notes.clone(),
            );
            turn.candidate = Some(start);
            Some(event)
        } else {
            None
        }
    } else {
        None
    };
    let visible = turn.answer().text.len();
    let session = turn.c.api.as_mut().unwrap();
    let mut ids = HashSet::new();
    let has_calls = match session.provider {
        Provider::OpenAi => reply
            .items
            .iter()
            .any(|item| item["type"] == "function_call"),
        Provider::Anthropic => reply.items[0]["content"]
            .as_array()
            .unwrap()
            .iter()
            .any(|block| block["type"] == "tool_use"),
    };
    // The provider rejects an empty reply in later requests, which would block the conversation.
    let empty = match session.provider {
        Provider::OpenAi => reply.items.is_empty(),
        Provider::Anthropic => reply.items[0]["content"].as_array().unwrap().is_empty(),
    };
    let keep = !empty && reply.end.is_ok() && (!has_calls || reply.end == Ok(Next::Tools));
    let mut compacted = false;
    if keep {
        if !reply
            .items
            .iter()
            .all(|item| within_depth(item, JSON_DEPTH - 1))
        {
            return Err(Failure::Protocol);
        }
        if reply
            .calls
            .iter()
            .any(|call| call.id.is_empty() || !ids.insert(&call.id))
        {
            return Err(Failure::Protocol);
        }
        session.pending = reply.calls.iter().map(|call| call.id.clone()).collect();
        session.results = None;
        compacted = session.append_reply(std::mem::take(&mut reply.items), earlier_items);
        session.visible = visible;
        if session.memory_pending {
            session.memory = Some(MemoryReceipt {
                list: turn.memory.clone(),
                project: turn.c.project_id,
                compacted: false,
            });
            session.memory_pending = false;
        }
        if compacted && let Some(receipt) = &mut session.memory {
            receipt.compacted = true;
        }
        if compacted {
            turn.answer().notices.push(Notice::Compacted);
        }
    }
    turn.save()?;
    if let Some(event) = correction {
        (turn.on_event)(event);
    }
    if compacted {
        (turn.on_event)(Event::Notice(Notice::Compacted));
    }
    if has_calls && matches!(reply.end, Ok(Next::Continue | Next::Done)) {
        return Err(Failure::Protocol);
    }
    if !keep && reply.end == Ok(Next::Continue) {
        return Err(Failure::EmptyAnswer);
    }
    reply.end
}

fn within_depth(value: &Value, remaining: usize) -> bool {
    match value {
        Value::Array(items) => {
            remaining > 0 && items.iter().all(|item| within_depth(item, remaining - 1))
        }
        Value::Object(fields) => {
            remaining > 0
                && fields
                    .values()
                    .all(|item| within_depth(item, remaining - 1))
        }
        _ => true,
    }
}
