#!/usr/bin/env python3
"""Local protocol fixture. Only receives fictional data from chat.rs."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import tomllib
import uuid

root = Path(__file__).parent
case = (root / "case").read_text()
args = sys.argv[1:]
claude = sys.argv[0].endswith("claude")
sid = str(uuid.uuid4())
memory = dict(scope="general", type="note", text="Prefer short replies")
proposals = [dict(memory, text=" "), dict(memory, text="Failed"), memory, dict(memory, text="Too late")]
questions = dict(questions=[dict(title="Season", options=["Summer", "Winter"])])
assert "fictional" not in str(args)
assert not any(key.endswith("API_KEY") for key in os.environ)


def emit(**v):
    print(json.dumps(v), flush=True)


def option(key):
    return args[args.index(key) + 1]


def malformed():
    if case == "garbage":
        print("invalid")
        sys.exit()
    if case == "huge":
        print("z" * 2200000, end="")
        sys.exit()


def prompt(text, resumed):
    assert not list(Path.cwd().iterdir())
    assert "fictional" in text or text.endswith("Current user message:\n")
    assert any("fictional" in p.read_text() for p in (root / "store").glob("*.json"))
    project_lines = [line for line in text.splitlines() if line.startswith("Chat project (")]
    assert len(project_lines) == 1
    if case == "resume_project":
        assert resumed and "Quoted history" not in text
        (root / "project-line").write_text(project_lines[0])
    if case == "after_questions":
        assert not resumed and '"questions":[' in text and 'Season' in text and 'Winter' in text
    if case == "resume":
        assert resumed and "Quoted history" not in text
    if case == "files_rejected_resumed":
        assert resumed
    if case == "retry_without_files":
        assert not resumed and "Quoted history" in text
        assert "Earlier attachments left out" in text and "fictional file.jpg" in text
    if case == "no_default":
        assert not resumed and "Quoted history" in text and "first fictional" in text
    if case == "restored":
        assert not resumed and "Quoted history" in text
        assert "The data was replaced by a backup, so IDs from earlier messages are no longer valid and you must read the data before writing." in text
    if case in ("lost", "switch", "after_crash"):
        assert not resumed and "Quoted history" in text and "first fictional" in text
    if case == "after_crash":
        assert '"error":"program"' in text and '"text":"answer"' in text
    if case == "truncate":
        assert "first fictional" not in text and "second fictional" in text
    if case in ("hang", "orphan"):
        child = subprocess.Popen(["sleep", "60"])
        (root / "pid").write_text(str(child.pid))
    if case == "stderr":
        sys.stderr.write("fictional" * 10000)
        sys.stderr.flush()
    (root / "prompt").write_text(text)
    (root / "started").touch()

def file_input(blocks):
    if case in ("files_rejected_history", "files_model_refused", "files_again"):
        assert any("attachment contents" in block.get("text", "") for block in blocks[:-1])
        return
    if not case.startswith("files"):
        assert len(blocks) == 1 and blocks[0]["type"] == "text"
        return
    assert blocks[-1]["type"] == "text"
    assert all(block["type"] != "localImage" for block in blocks)
    content = json.dumps(blocks)
    assert str(root) not in content and "fictional file" in content
    if case == "files_history":
        assert "Quoted history" in content
    if case == "files_omitted":
        assert "Earlier attachments left out" in content and "fictional file.txt" in content
    if case == "files_missing":
        assert "is missing or unreadable" in content
        return
    if case == "files_memory":
        assert "remember this" in content
        return
    if case in ("files_omitted", "files_text"):
        return
    if claude:
        assert any(block["type"] == "image" and block["source"]["type"] == "base64" for block in blocks)
        assert any(block["type"] == "document" and block["source"]["media_type"] == "application/pdf"
                   for block in blocks)
    else:
        images = [block for block in blocks if block["type"] == "image"]
        assert len(images) == 21 and all(image["url"].startswith("data:image/jpeg;base64,") for image in images)
        assert "Only the first" in content and "PDF text" in content
    assert "attachment contents" in content


def interrupt():
    if case in ("crash", "orphan"):
        os._exit(9)
    if case == "hang":
        time.sleep(60)

def block_input():
    child = subprocess.Popen(["sleep", "60"])
    (root / "pid").write_text(str(child.pid))
    time.sleep(60)

if case == "silent":
    block_input()
if args == ["--version"]:
    print("0.1.0" if case == "old" else ("2.1.358 (Claude Code)" if claude else "codex-cli 0.180.0"))
    sys.exit()
if args[0] == "auth":
    print(json.dumps(dict(loggedIn=case != "out", authMethod="api-key" if case == "key_auth" else "claude.ai"), indent=2))
    sys.exit(case == "out")
if args[0] == "purge":
    assert args[1] == "--yes" and Path(args[2]).parent == (root / "work").resolve()
    uuid.UUID(Path(args[2]).name)
    (root / "purged").touch()
    sys.exit(case == "keep")

def mcp_args(args):
    assert args[:2] == ["--db", str(root / "db")]
    if len(args) > 2:
        assert len(args) == 4 and args[2] == "--chat-turn"
        assert uuid.UUID(hex=args[3]).hex == args[3]
        (root / "turn").write_text(args[3])
        return True
    return False


def expected_model(tracked):
    # A test that chooses a model writes what the program should receive.
    chosen = root / "model"
    if chosen.exists():
        return chosen.read_text() or None
    return None if tracked else "demo"


refusal = "There's an issue with the selected model (demo)."
unsupported = "The 'demo' model is not supported when using Codex."

if claude:
    (root / "claude-turn").touch()
    assert "--restricted" in args and "--strict-mcp-config" in args and "--disable-slash-commands" in args
    assert option("--setting-sources") == "" and option("--permission-mode") == "dontAsk"
    assert option("--tools") == "WebSearch" and option("--allowedTools") == "WebSearch,mcp__pimp"
    assert "pimp" in option("--append-system-prompt")
    servers = json.loads(option("--mcp-config"))["mcpServers"]
    assert set(servers) == {"pimp"}
    assert servers["pimp"]["command"] == str(root / "mcp")
    tracked = mcp_args(servers["pimp"]["args"])
    model = option("--model") if "--model" in args else None
    assert model == expected_model(tracked)
    assert option("--input-format") == "stream-json"
    if case == "files_blocked":
        block_input()
    user = json.loads(sys.stdin.readline())
    assert user["type"] == "user" and user["message"]["role"] == "user"
    blocks = user["message"]["content"]
    file_input(blocks)
    text = blocks[-1]["text"]
    if "--resume" in args:
        sid = option("--resume")
        if case == "lost":
            print("No conversation found with session ID", file=sys.stderr)
            sys.exit(1)
    malformed()
    if case == "refused_early":
        emit(type="result", subtype="error_during_execution", is_error=True, errors=[refusal])
        sys.exit(1)
    if case == "refused_exit":
        print(refusal, file=sys.stderr)
        sys.exit(1)
    tools = ["WebSearch", "mcp__pimp__list"]
    servers = [dict(name="pimp", status="connected")]
    if case == "extra":
        tools.append("Bash")
    if case == "server":
        servers.append(dict(name="other"))
    emit(type="system", subtype="init", session_id=sid, tools=tools, mcp_servers=servers,
         model="fictional-" + (model or "default"))
    if case in ("extra", "server"):
        time.sleep(60)
    prompt(text, "--resume" in args)
    if case == "compact":
        emit(type="system", subtype="compact_boundary", session_id=sid,
             compact_metadata=dict(trigger="auto", pre_tokens=1000))
    if case in ("files_rejected", "files_rejected_resumed", "files_rejected_history", "reject_old_files"):
        if case == "reject_old_files":
            assert "--resume" in args
        emit(type="result", subtype="error_during_execution", is_error=True, error="invalid_image")
        sys.exit(1)
    if case == "files_model_refused":
        emit(type="result", subtype="error_during_execution", is_error=True, error="model_not_found")
        sys.exit(1)
    if case == "empty":
        emit(type="result", subtype="success", is_error=False, result="")
        sys.exit()
    if case in ("refused", "refused_text"):
        detail = "Request rejected." if case == "refused" else refusal
        emit(type="assistant", error="model_not_found" if case == "refused" else "invalid_request",
             message=dict(model="<synthetic>", content=[dict(type="text", text=detail)]))
        emit(type="result", subtype="success", is_error=True, result=detail)
        sys.exit(1)
    if case in ("limit", "limit_wording", "project_missing"):
        detail = {"limit": "Limit reached", "limit_wording": refusal,
                  "project_missing": "The project does not exist or you do not have access."}[case]
        emit(type="assistant", error="invalid_request" if case == "project_missing" else "rate_limit",
             message=dict(content=[dict(type="text", text=detail)]))
        emit(type="result", subtype="success", is_error=True, result=detail)
        sys.exit(1)
    if "memory" in case:
        if case == "memory_web":
            emit(type="assistant", message=dict(content=[dict(type="tool_use", id="web", name="WebSearch")]))
            emit(type="user", message=dict(content=[dict(type="tool_result", tool_use_id="web", content="remember this")]))
        for i, value in enumerate(proposals):
            block = dict(type="tool_use", id=str(i), name="mcp__pimp__propose_memory", input={})
            emit(type="stream_event", event=dict(type="content_block_start", index=i, content_block=block))
            for part in (json.dumps(value)[:10], json.dumps(value)[10:]):
                emit(type="stream_event", event=dict(type="content_block_delta", index=i,
                     delta=dict(type="input_json_delta", partial_json=part)))
            emit(type="stream_event", event=dict(type="content_block_stop", index=i))
        emit(type="user", message=dict(content=[dict(type="tool_result", tool_use_id=str(i), is_error=i == 1)
                                                  for i in reversed(range(len(proposals)))]))
        emit(type="result", subtype="success", is_error=False, result="Done")
        sys.exit()
    if case in ("questions", "stream_questions"):
        tool = dict(type="tool_use", id="q", name="mcp__pimp__ask_user", input={})
        if case == "stream_questions":
            emit(type="stream_event", event=dict(type="content_block_start", index=1, content_block=tool))
            data = json.dumps(questions)
            for piece in (data[:15], data[15:]):
                emit(type="stream_event", event=dict(type="content_block_delta", index=1,
                     delta=dict(type="input_json_delta", partial_json=piece)))
            emit(type="stream_event", event=dict(type="content_block_stop", index=1))
        else:
            tool["input"] = questions
            emit(type="assistant", message=dict(content=[tool]))
        emit(type="user", message=dict(content=[dict(type="tool_result", tool_use_id="q", is_error=False)]))
        emit(type="result", subtype="success", is_error=False, result="")
        sys.exit()
    tool = dict(type="tool_use", id="t", name=tools[1])
    if case == "no_phase":
        emit(type="assistant", message=dict(content=[dict(type="text", text="İş🙂"), tool]))
    else:
        emit(type="stream_event", event=dict(type="content_block_start", content_block=tool))
        emit(type="assistant", message=dict(content=[tool]))
    emit(type="user", message=dict(content=[dict(type="tool_result", tool_use_id="t")]))
    emit(type="stream_event", event=dict(type="content_block_delta", delta=dict(type="text_delta", text="answer")))
    interrupt()
    emit(type="assistant", message=dict(content=[dict(type="text", text="answer")]))
    emit(type="result", subtype="success", is_error=False, result="answer")
    sys.exit()

assert args[0] == "app-server" and option("--forced-login-method") == "chatgpt"
flags = [args[i+1] for i, a in enumerate(args) if a == "--disable"]
config = tomllib.loads("\n".join(args[i+1] for i, a in enumerate(args) if a == "-c"))
tracked = mcp_args(config["mcp_servers"]["pimp"]["args"])
assert config["mcp_servers"]["pimp"]["default_tools_approval_mode"] == "approve"
assert "pimp" in config["developer_instructions"]
assert set("shell_tool unified_exec apps plugins hooks computer_use browser_use browser_use_external in_app_browser image_generation view_image".split()) <= set(flags)
features = inventory = resumed = False
for line in sys.stdin:
    req = json.loads(line)
    m = req["method"]
    p = req.get("params")
    result = {}
    if m == "initialize":
        malformed()
    elif m == "initialized":
        continue
    elif m == "account/read":
        result = dict(account=None if case == "out" else dict(type="chatgpt"))
    elif m == "config/read":
        if case == "config":
            config["mcp_servers"]["alien"] = {}
        if case == "instructions":
            config["instructions"] = "unexpected"
        result = dict(config=config)
    elif m == "thread/delete":
        (root / "deleted").touch()
        if case == "keep":
            sys.exit(1)
    elif m in ("thread/start", "thread/resume"):
        assert p["sandbox"] == "read-only" and p["approvalPolicy"] == "never"
        assert p.get("model") == expected_model(tracked)
        assert p["config"]["web_search"] == "live"
        if case == "refused_start":
            emit(id=req["id"], error=dict(message=unsupported))
            continue
        resumed = m == "thread/resume"
        if resumed:
            assert p["excludeTurns"] is True
            sid = p["threadId"]
            if case == "lost":
                emit(id=req["id"], error=dict(message="no rollout found for thread"))
                continue
        result = dict(thread=dict(id=sid), sandbox=dict(type="readOnly"), modelProvider="openai",
                      approvalPolicy="never", instructionSources=["file"] if case == "source" else [],
                      model=p.get("model") or "fictional-default")
    elif m == "model/list":
        if case == "list_hang":
            child = subprocess.Popen(["sleep", "60"])
            (root / "pid").write_text(str(child.pid))
            time.sleep(60)
        if p["cursor"] is None:
            result = dict(data=[dict(model="fictional-hidden", displayName="Hidden", hidden=True,
                                     isDefault=False)], nextCursor="next")
        else:
            result = dict(data=[
                dict(model="fictional-default", displayName="Fictional Default", hidden=False,
                                     isDefault=case != "no_default"),
                dict(model="fictional-other", displayName="Fictional Other", hidden=False,
                     isDefault=False)])
    elif m == "experimentalFeature/list":
        features = True
        data = [dict(name=f, enabled=f not in flags) for f in p["names"]]
        if case == "unknown":
            data.pop(0)
        if case == "on":
            data[0]["enabled"] = True
        result = dict(data=data)
    elif m == "mcpServerStatus/list":
        assert p["threadId"] == sid
        inventory = True
        result = dict(data=[dict(name="pimp", runtimeStatus="connected", tools=dict(list={}))])
        if case == "server":
            result["data"].append(dict(name="other"))
        if case == "page":
            result["nextCursor"] = "more"
    elif m == "turn/start":
        assert features and inventory
        file_input(p["input"])
        prompt(p["input"][-1]["text"], resumed)
        emit(id=req["id"], result=dict(turn=dict(id="turn")))
        if case in ("files_rejected", "files_rejected_resumed", "files_rejected_history", "reject_old_files"):
            if case == "reject_old_files":
                assert resumed
            emit(method="error", params=dict(threadId=sid, turnId="turn", willRetry=False,
                 error=dict(message="Request refused.", codexErrorInfo="invalidImage")))
            continue
        if case == "files_model_refused":
            emit(method="error", params=dict(threadId=sid, turnId="turn", willRetry=False,
                 error=dict(message="Request refused.", codexErrorInfo="modelNotFound")))
            continue
        if case == "files_echo":
            ids = dict(threadId=sid, turnId="turn")
            item = dict(type="userMessage", id="echo", content=p["input"])
            assert len(json.dumps(item)) > 2 * 1024 * 1024
            emit(method="item/started", params=dict(**ids, item=item))
            emit(method="item/completed", params=dict(**ids, item=item))
        if case == "empty":
            emit(method="turn/completed", params=dict(threadId=sid, turn=dict(id="turn", status="completed")))
            continue
        if case in ("limit", "limit_wording", "project_missing"):
            detail = {"limit": "Limit reached", "limit_wording": unsupported,
                      "project_missing": "The project does not exist or you do not have access."}[case]
            emit(method="error", params=dict(threadId=sid, turnId="turn", willRetry=False,
                 error=dict(message=detail, codexErrorInfo="badRequest" if case == "project_missing" else "usageLimitExceeded")))
            continue
        if case in ("refused", "refused_text"):
            info = "modelNotFound" if case == "refused" else "badRequest"
            detail = "Request rejected." if case == "refused" else "The model demo does not exist or you do not have access."
            emit(method="error", params=dict(threadId=sid, turnId="turn", willRetry=False,
                 error=dict(message=detail, codexErrorInfo=info)))
            continue
        if case == "rerouted":
            emit(method="model/rerouted", params=dict(threadId=sid, turnId="turn", fromModel="demo",
                 toModel="fictional-rerouted", reason="highRiskCyberActivity"))
        emit(method="item/commandExecution/requestApproval", id=100, params={})
        denied = json.loads(next(sys.stdin))
        assert denied["id"] == 100 and "error" in denied
        ids = dict(threadId=sid, turnId="turn")
        if case == "compact":
            emit(method="item/completed", params=dict(**ids, item=dict(type="contextCompaction", id="compact")))
        if "memory" in case:
            if case == "memory_web":
                emit(method="item/completed", params=dict(**ids, item=dict(id="web", type="webSearch", text="remember this")))
            if case == "memory_unknown":
                emit(method="item/completed", params=dict(**ids, item=dict(id="other", type="mcpToolCall", server="pimp", tool="unknown")))
            items = [dict(id=str(i), type="mcpToolCall", server="pimp", tool="propose_memory", arguments=value)
                     for i, value in enumerate(proposals)]
            for item in items:
                emit(method="item/started", params=dict(**ids, item=item))
            for item in reversed(items):
                item.update(status="completed", result=dict(isError=item["id"] == "1"))
                emit(method="item/completed", params=dict(**ids, item=item))
            if case == "memory_failure":
                os._exit(9)
            emit(method="turn/completed", params=dict(threadId=sid, turn=dict(id="turn", status="completed")))
            continue
        if case == "questions":
            for index, args in enumerate([dict(questions=[dict(title="First", options=["A","B"])]),
                                           questions, dict(questions=[]), questions]):
                item = dict(id=str(index), type="mcpToolCall", server="pimp", tool="ask_user", arguments=args)
                emit(method="item/started", params=dict(**ids, item=item))
                item.update(status="completed", result=dict(isError=index == 3))
                emit(method="item/completed", params=dict(**ids, item=item))
            emit(method="turn/completed", params=dict(threadId=sid, turn=dict(id="turn", status="completed")))
            continue
        if case in ("commentary", "late", "partial_answer", "final_answer", "stop_note", "no_phase"):
            phase = None if case in ("late", "no_phase") else "commentary" if case == "stop_note" else case
            note = dict(type="agentMessage", id="note", phase=phase)
            emit(method="item/started", params=dict(**ids, item=note))
            emit(method="item/agentMessage/delta", params=dict(**ids, itemId="note", delta="İş🙂"))
            if case == "stop_note":
                time.sleep(60)
            note.update(text="İş🙂", phase="commentary" if case == "late" else phase)
            emit(method="item/completed", params=dict(**ids, item=note))
        item = dict(id="t", type="commandExecution" if case == "extra" else "mcpToolCall",
                    server="pimp", tool="list", status="completed")
        for action in ("started", "completed"):
            emit(method="item/"+action, params=dict(**ids, item=item))
        emit(method="item/agentMessage/delta", params=dict(**ids, itemId="a", delta="answer"))
        interrupt()
        emit(method="item/completed", params=dict(**ids, item=dict(type="agentMessage", id="a", text="answer")))
        emit(method="turn/completed", params=dict(threadId=sid, turn=dict(id="turn", status="completed")))
        continue
    else:
        sys.exit(2)
    emit(id=req["id"], result=result)
    if case == "files_blocked" and m == "mcpServerStatus/list":
        block_input()
