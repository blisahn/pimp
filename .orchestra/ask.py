#!/usr/bin/env python3
"""Send one message to Codex or Antigravity, print the reply and record both.

The agent runs in its own worktree outside this repository, so ignored personal
files are not there. Live activity goes to state/<agent>.log and the conversation
to state/conversation.jsonl, which the tmux panes display.
"""
import argparse
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import threading
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATE = ROOT / ".orchestra" / "state"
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


def command(agent, prompt, thread, write):
    if agent == "codex":
        sandbox = "workspace-write" if write else "read-only"
        options = ["--json", "-c", f'sandbox_mode="{sandbox}"', "-c", 'approval_policy="never"']
        if thread:
            return ["codex", "exec", "resume", *options, thread, prompt]
        return ["codex", "exec", *options, prompt]
    # Plan mode denies every command when headless. The sandbox allows them, so agy can
    # write inside its worktree; main() reports any change it leaves there.
    options = ["--output-format", "stream-json", "--sandbox"]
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
            return f"[{step.get('step_type')}]\n"
    return ""


def stop(process):
    """Kill the agent and its children, which could otherwise keep the output open."""
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("agent", choices=["codex", "agy"])
    parser.add_argument("message")
    parser.add_argument("--continue", dest="resume", action="store_true",
                        help="continue this agent's previous conversation")
    parser.add_argument("--write", action="store_true", help="let Codex edit its worktree")
    parser.add_argument("--keep", action="store_true", help="keep the worktree as it is")
    parser.add_argument("--ref", default="main", help="commit to work on (default: main)")
    parser.add_argument("--minutes", type=float, default=20, help="time limit (default: 20)")
    args = parser.parse_args()
    if args.write and args.agent != "codex":
        parser.error("--write is only supported for codex")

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

    record("claude", args.agent, args.message)
    reader = read_codex if args.agent == "codex" else read_agy
    result = {"reply": "", "done": False, "error": None, "thread": None}
    with (STATE / f"{args.agent}.log").open("a", encoding="utf-8") as log:
        log.write(f"\n── {datetime.now():%H:%M:%S} " + "─" * 30 + "\n")
        log.flush()
        process = subprocess.Popen(command(args.agent, args.message, thread, args.write),
                                   cwd=tree, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                   stderr=(STATE / f"{args.agent}.err").open("w"),
                                   text=True, encoding="utf-8", errors="replace",
                                   start_new_session=True)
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
        log.write("\n")

    if result["thread"]:
        thread_file.write_text(result["thread"])
    if process.returncode != 0 or not result["done"] or not result["reply"].strip():
        errors = (STATE / f"{args.agent}.err").read_text(errors="replace")[-1500:]
        problem = f"FAILED (exit {process.returncode}): {result['error'] or errors}"
        record(args.agent, "claude", problem)
        sys.exit(problem)
    record(args.agent, "claude", result["reply"])
    print(result["reply"])
    changes = git("status", "--porcelain", cwd=tree)
    if changes:
        print(f"\nUncommitted changes in {tree}:\n{changes}")


if __name__ == "__main__":
    main()
