#!/usr/bin/env python3
"""Send one message to Codex, Claude Code or Antigravity, print the reply and record both.

The agent runs in its own worktree outside this repository, so ignored personal
files are not there. Codex answers in the session open in its tmux pane when there is
one (state/codex.live holds its id); otherwise it runs in the background. Claude Code
opens in the same pane. Antigravity always runs in the background; the pane then shows
its live output. The conversation goes to state/conversation.jsonl, which the bottom pane displays.
"""
import argparse
import fcntl
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path

import render

ROOT = Path(__file__).resolve().parent.parent
STATE = ROOT / ".orchestra" / "state"
CODEX_SESSIONS = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "sessions"
START_SECONDS = 45  # how long an open Codex session may take to pick up a message
VIEWERS = {"agy": ("AGY", "#a78bfa"), "claude-code": ("CLAUDE CODE", "#e0a458")}
# Claude Code may write and run commands only inside its worktree.
CLAUDE_SETTINGS = {"sandbox": {"enabled": True, "failIfUnavailable": True,
                               "autoAllowBashIfSandboxed": True, "allowUnsandboxedCommands": False}}
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def git(*args, cwd=ROOT):
    return subprocess.run(["git", *args], cwd=cwd, check=True,
                          capture_output=True, text=True).stdout.strip()


def record(who, to, text):
    entry = {"time": datetime.now().astimezone().isoformat(), "from": who, "to": to, "text": text}
    with (STATE / "conversation.jsonl").open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def prepare(agent, ref, keep):
    """Return the agent's worktree, moved to ref unless its changes should be kept."""
    tree = ROOT.parent / f"{ROOT.name}-agents" / agent
    if not tree.exists():
        tree.parent.mkdir(exist_ok=True)
        git("worktree", "add", "--detach", str(tree), ref)
    elif f"worktree {tree}" not in git("worktree", "list", "--porcelain").splitlines():
        sys.exit(f"{tree} exists but is not a worktree of this repository.")
    elif not keep:
        if git("status", "--porcelain", cwd=tree):
            sys.exit(f"{tree} has uncommitted changes. Integrate or discard them first, "
                     "or pass --keep to continue on top of them.")
        git("checkout", "--detach", git("rev-parse", ref), cwd=tree)
    return tree


def claude_options(write, model, effort, settings=None):
    options = ["--model", model, "--effort", effort, "--strict-mcp-config",
               "--permission-mode", "acceptEdits" if write else "dontAsk",
               "--settings", json.dumps({**CLAUDE_SETTINGS, **(settings or {})})]
    return options if write else [*options, "--disallowedTools=Edit,Write,NotebookEdit"]


def command(agent, prompt, thread, write, model, effort):
    if agent == "codex":
        sandbox = "workspace-write" if write else "read-only"
        options = ["--json", "-c", f'sandbox_mode="{sandbox}"', "-c", 'approval_policy="never"',
                   "-m", model, "-c", f'model_reasoning_effort="{effort}"']
        if thread:
            return ["codex", "exec", "resume", *options, thread, prompt]
        return ["codex", "exec", *options, prompt]
    if agent == "claude-code":
        options = ["--output-format", "stream-json", "--verbose", *claude_options(write, model, effort)]
        if thread:
            options += ["--resume", thread]
        return ["claude", *options, "-p", prompt]
    # Plan mode denies every command when headless. The sandbox allows them, so agy can
    # write inside its worktree; main() reports any change it leaves there.
    options = ["--output-format", "stream-json", "--sandbox"]
    if model:
        options += ["--model", model]
    if thread:
        options += ["--conversation", thread]
    return ["agy", *options, "-p", prompt]


def read_codex(event, result):
    """Update result from one event and return the text to show live."""
    kind, item = event.get("type"), event.get("item") or {}
    if kind == "thread.started":
        result["thread"] = event.get("thread_id")
    elif kind == "turn.completed":
        result["done"] = True
    elif kind in ("turn.failed", "error"):
        result["error"] = json.dumps(event.get("error") or event.get("message"))
        return result["error"] + "\n"
    elif kind == "item.started" and item.get("type") == "command_execution":
        return f"$ {item.get('command')}\n"
    elif kind == "item.completed":
        if item.get("type") == "agent_message":
            result["reply"] = item.get("text", "")
            return result["reply"] + "\n"
        if item.get("type") == "command_execution":
            return f"  exit {item.get('exit_code')}\n"
        if item.get("type") == "file_change":
            return "".join(f"edited {c.get('path')}\n" for c in item.get("changes", []))
    return ""


def read_agy(event, result):
    if event.get("event") == "init":
        result["thread"] = event.get("conversation_id")
    elif event.get("event") == "result":
        final = event.get("result") or {}
        result["reply"] = final.get("response", "")
        result["done"] = final.get("status") == "SUCCESS"
        if not result["done"]:
            result["error"] = json.dumps(final)
    elif event.get("event") == "step_update":
        step = event.get("step_update") or {}
        if step.get("step_type") == "agent_response":
            return step.get("text_delta", "")
        if step.get("state") == "ACTIVE" and step.get("step_type") != "user_input":
            info = (step.get("tool_info") or {}).get("parameters") or {}
            if not step.get("tool_name"):
                return ""
            return f"\n{render.step(step['tool_name'], info)}\n"
    return ""


def read_claude(event, result):
    if event.get("type") == "system" and event.get("subtype") == "init":
        result["thread"] = event.get("session_id")
        result["model"] = event.get("model")
        return f"{event.get('model')}\n"
    if event.get("type") == "result":
        result["reply"] = event.get("result") or ""
        result["done"] = event.get("subtype") == "success" and not event.get("is_error")
        if not result["done"]:
            result["error"] = result["reply"] or event.get("subtype")
    elif event.get("type") == "assistant":
        shown = []
        for block in (event.get("message") or {}).get("content", []):
            if block.get("type") == "text":
                shown.append(block["text"] + "\n")
            elif block.get("type") == "tool_use":
                info = block.get("input") or {}
                detail = info.get("command") or info.get("file_path") or info.get("pattern") or ""
                shown.append(f"$ {detail}\n" if block["name"] == "Bash" else f"{block['name']} {detail}\n")
        return "".join(shown)
    return ""


def agent_pane():
    """Return the id of this project's agent pane, or None."""
    if not shutil.which("tmux"):
        return None
    panes = subprocess.run(["tmux", "list-panes", "-a", "-F", "#{pane_id} #{@agent} #{@root}"],
                           capture_output=True, text=True).stdout.splitlines()
    return next((line.split()[0] for line in panes if line.endswith(tuple(f" {name} {ROOT}" for name in ("CODEX", *(v[0] for v in VIEWERS.values()))))), None)


def label(pane, name, color):
    for option, value in (("@agent", name), ("@color", color)):
        subprocess.run(["tmux", "set", "-p", "-t", pane, option, value], check=True)


def show_log(pane, log, agent):
    """Follow a background agent's log in the pane. The idle Codex session stays saved."""
    subprocess.run(["tmux", "respawn-pane", "-k", "-t", pane, "-c", str(ROOT),
                    shlex.join(["python3", ".orchestra/view.py", str(log)])], check=True)
    label(pane, *VIEWERS[agent])


def open_live(pane, tree, model, effort, new):
    """Show a session with this model and effort in the pane and return its id.

    The pane runs without Codex's shared background server, which would keep the
    session's old model and lock the session.
    """
    saved = STATE / "codex.live"
    options = ["-m", model, "-c", f'model_reasoning_effort="{effort}"']
    if new or not saved.exists():
        made = subprocess.run(["codex", "exec", "--json", *options, "-s", "read-only",
                               "Reply only: hazır"], cwd=tree, stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=120)
        found = re.search(r'"thread_id":"([^"]+)"', made.stdout)
        if made.returncode or not found:
            sys.exit(f"Could not start a Codex session: {made.stderr[-500:]}")
        saved.write_text(found[1])
    thread = saved.read_text().strip()
    shell = shlex.join(["codex", "resume", thread, "--no-daemon", *options,
                        "-s", "workspace-write", "-a", "never"])
    subprocess.run(["tmux", "respawn-pane", "-k", "-t", pane, "-c", str(tree), shell], check=True)
    label(pane, "CODEX", "#10a37f")
    for _ in range(40):
        time.sleep(0.5)
        screen = subprocess.run(["tmux", "capture-pane", "-p", "-t", pane],
                                capture_output=True, text=True).stdout
        if "open in another app" in screen:
            sys.exit("Another program holds this Codex session. Use --new.")
        if "Ask Codex to do anything" in screen:
            return thread
    sys.exit("Codex did not become ready in its pane.")


def ask_claude(pane, tree, thread, message, minutes, write, model, effort):
    """Run Claude Code's own screen in the pane; a hook reports the end of the turn."""
    done = STATE / "claude-code.done"
    done.unlink(missing_ok=True)
    save = {"type": "command", "command": "cat > " + shlex.quote(str(done) + ".tmp")
            + " && " + shlex.join(["mv", str(done) + ".tmp", str(done)])}
    hooks = {event: [{"hooks": [save]}] for event in ("Stop", "StopFailure")}
    session = thread or str(uuid.uuid4())
    shell = shlex.join([
        "env", "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1", "claude",
        *(["--resume", session] if thread else ["--session-id", session]),
        *claude_options(write, model, effort, {"hooks": hooks}), "--", f"[Claude] {message}"])
    subprocess.run(["tmux", "respawn-pane", "-k", "-t", pane, "-c", str(tree), shell], check=True)
    label(pane, *VIEWERS["claude-code"])
    (STATE / "claude-code.thread").write_text(session)
    started = time.monotonic()
    while time.monotonic() - started < minutes * 60:
        time.sleep(0.5)
        if done.exists():
            event = json.loads(done.read_text())
            reply = event.get("last_assistant_message") or ""
            if event.get("hook_event_name") == "StopFailure":
                return None, f"{event.get('error')}: {reply}"
            return reply, None
        dead = subprocess.run(["tmux", "display", "-p", "-t", pane, "#{pane_dead} #{pane_current_command}"],
                              capture_output=True, text=True).stdout
        if not dead.startswith("0"):
            return None, "Claude Code closed in its pane."
    return None, f"No reply within {minutes:g} minutes; Claude Code may still be working in its pane."


def ask_live(pane, thread, message, minutes, model, effort):
    """Queue a message into the open session and wait for the end of its turn.

    Stops the turn if Codex runs it with another model or effort than requested.
    """
    path = next(CODEX_SESSIONS.rglob(f"*{thread}.jsonl"), None)
    if path is None:
        return None, f"No log found for Codex session {thread}."
    text = f"[Claude] {message}"
    with path.open(encoding="utf-8", errors="replace") as log:
        log.seek(0, os.SEEK_END)
        queued = subprocess.run(["codex", "queue", "--thread", thread, "--message", text],
                                capture_output=True, text=True)
        if queued.returncode:
            return None, queued.stderr.strip()
        started, turn, pending, used = time.monotonic(), None, "", None
        while time.monotonic() - started < minutes * 60:
            pending += log.readline()
            if not pending.endswith("\n"):
                if turn is None and time.monotonic() - started > START_SECONDS:
                    return None, ("Codex has not picked the message up; another session may be "
                                  "open in its pane. It stays queued there, so do not resend it.")
                time.sleep(0.5)
                continue
            entry = json.loads(pending)
            payload = entry.get("payload") or {}
            pending = ""
            if entry.get("type") == "turn_context":
                used = (payload.get("model"), payload.get("effort"))
            item = payload.get("item") or {}
            if item.get("type") == "UserMessage":
                if "".join(c.get("text", "") for c in item.get("content", [])).strip() == text.strip():
                    turn = payload.get("turn_id")
                    if used != (model, effort):
                        subprocess.run(["tmux", "send-keys", "-t", pane, "Escape"])
                        return None, f"Codex used {used} instead of {(model, effort)}; stopped it."
            elif turn and payload.get("turn_id") == turn:
                if payload.get("type") == "task_complete":
                    return payload.get("last_agent_message"), None
                if payload.get("type") == "turn_aborted":
                    return None, "The turn was interrupted."
    return None, f"No reply within {minutes:g} minutes; Codex may still be working in its pane."


def environment(agent):
    """Keep the worker apart from the Claude session that calls it and from its memory."""
    if agent != "claude-code":
        return None
    env = {k: v for k, v in os.environ.items() if not k.startswith("CLAUDE")}
    return {**env, "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1"}


def show_changes(tree):
    changes = git("status", "--porcelain", cwd=tree)
    if changes:
        print(f"\nUncommitted changes in {tree}:\n{changes}")


def stop(process):
    """Kill the agent and its children, which could otherwise keep the output open."""
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("agent", choices=["codex", "claude-code", "agy"])
    parser.add_argument("message")
    parser.add_argument("--continue", dest="resume", action="store_true",
                        help="continue this agent's previous background conversation")
    parser.add_argument("--model", help="model; required for codex and claude-code")
    parser.add_argument("--effort", help="reasoning effort; required for codex and claude-code")
    parser.add_argument("--new", action="store_true",
                        help="start a new Codex session in the pane instead of continuing")
    parser.add_argument("--background", action="store_true",
                        help="run apart from the pane, with no earlier context")
    parser.add_argument("--write", action="store_true", help="let Claude Code or a background Codex run edit its worktree; the Codex pane always can")
    parser.add_argument("--keep", action="store_true", help="keep the worktree as it is")
    parser.add_argument("--ref", default="main", help="commit to work on (default: main)")
    parser.add_argument("--minutes", type=float, default=20, help="time limit (default: 20)")
    args = parser.parse_args()
    if args.write and args.agent == "agy":
        parser.error("--write is not supported for agy")

    if args.agent != "agy" and not (args.model and args.effort):
        parser.error(f"choose --model and --effort for {args.agent}")

    STATE.mkdir(exist_ok=True)
    lock = (STATE / f"{args.agent}.lock").open("w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit(f"{args.agent} is already working on a message.")

    thread_file = STATE / f"{args.agent}.thread"
    thread = None
    if args.resume:
        if not thread_file.exists():
            sys.exit(f"No previous conversation with {args.agent}.")
        thread = thread_file.read_text().strip()
    tree = prepare(args.agent, args.ref, args.keep)

    pane = None
    if args.agent == "claude-code" and not args.background or (
            args.agent == "codex" and not (args.background or args.resume)):
        pane = agent_pane()
    if pane and args.agent == "claude-code":
        busy = (STATE / "codex.lock").open("a")  # held until this process ends
        try:
            fcntl.flock(busy, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("Codex is working in the pane. Wait for it or use --background.")
    elif pane:
        live = open_live(pane, tree, args.model, args.effort, args.new)
    elif args.agent in VIEWERS and (viewer := agent_pane()):
        # Codex may be working in this pane, or start to: hold its lock while taking the pane.
        with (STATE / "codex.lock").open("a") as other:
            try:
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                pass
            else:
                log = STATE / f"{args.agent}.log"
                log.touch()
                show_log(viewer, log, args.agent)
                time.sleep(0.5)  # tail starts at the end, so it must be running first
    choice = f"[{' · '.join(filter(None, (args.model, args.effort)))}]\n" if args.model else ""
    record("claude", args.agent, choice + args.message)
    if pane:
        if args.agent == "claude-code":
            reply, problem = ask_claude(pane, tree, thread, args.message, args.minutes, args.write,
                                        args.model, args.effort)
        else:
            reply, problem = ask_live(pane, live, args.message, args.minutes, args.model, args.effort)
        if not problem and not (reply or "").strip():
            problem = "The agent returned an empty reply."
        record(args.agent, "claude", f"FAILED: {problem}" if problem else reply)
        if problem:
            sys.exit(f"FAILED: {problem}")
        print(reply)
        show_changes(tree)
        return
    reader = {"codex": read_codex, "claude-code": read_claude, "agy": read_agy}[args.agent]
    result = {"reply": "", "done": False, "error": None, "thread": None}
    with (STATE / f"{args.agent}.log").open("a", encoding="utf-8") as log:
        started = time.monotonic()
        log.write(f"\n## {args.agent} · {datetime.now():%H:%M}\n")
        log.flush()
        process = subprocess.Popen(command(args.agent, args.message, thread, args.write,
                                           args.model, args.effort),
                                   cwd=tree, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                   stderr=(STATE / f"{args.agent}.err").open("w"),
                                   text=True, encoding="utf-8", errors="replace",
                                   start_new_session=True, env=environment(args.agent))
        timer = threading.Timer(args.minutes * 60, stop, [process])
        timer.start()
        try:
            for line in process.stdout:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                log.write(CONTROL.sub("", reader(event, result) or ""))
                log.flush()
            process.wait()
        finally:
            timer.cancel()
            if process.poll() is None:
                stop(process)
        ok = process.returncode == 0 and result["done"]
        minutes = max(1, round((time.monotonic() - started) / 60))
        log.write(f"\n\n{'✓ Bitti' if ok else '✗ Tamamlanamadı'} ({minutes} dk)\n")

    if result["thread"]:
        thread_file.write_text(result["thread"])
    if process.returncode != 0 or not result["done"] or not result["reply"].strip():
        errors = (STATE / f"{args.agent}.err").read_text(errors="replace")[-1500:]
        problem = f"FAILED (exit {process.returncode}): {result['error'] or errors}"
        record(args.agent, "claude", problem)
        sys.exit(problem)
    record(args.agent, "claude", result["reply"])
    print(result["reply"])
    show_changes(tree)


if __name__ == "__main__":
    main()
