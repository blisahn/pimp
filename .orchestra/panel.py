#!/usr/bin/env python3
"""Show the conversation recorded by ask.py, live."""
import json
import re
import shutil
import time
from datetime import datetime
from pathlib import Path

from render import wrap

LOG = Path(__file__).resolve().parent / "state" / "conversation.jsonl"
HISTORY = 20
COLORS = {"claude": "38;2;217;119;87", "codex": "38;2;16;163;127", "agy": "38;2;96;165;250",
          "claude-code": "38;2;224;164;88"}
NAMES = {"claude": "CLAUDE", "codex": "CODEX", "agy": "ANTIGRAVITY", "claude-code": "CLAUDE CODE"}


def show(entry):
    clock = datetime.fromisoformat(entry["time"])
    who, to = entry["from"], entry["to"]
    print(f"\033[1;{COLORS[who]}m{NAMES[who]}\033[0m \033[2m→ {NAMES[to]} {clock:%H:%M:%S}\033[0m")
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", entry["text"])
    width = max(20, shutil.get_terminal_size().columns - 3)
    for line in text.splitlines():
        for part in wrap(line.rstrip(), width):
            print("  " + part)
    print(flush=True)


def main():
    LOG.parent.mkdir(exist_ok=True)
    LOG.touch()
    print("\033[2mClaude ↔ Codex\033[0m\n", flush=True)
    with LOG.open(encoding="utf-8") as f:
        lines = f.readlines()
        # The last line may still be half written.
        pending = lines.pop() if lines and not lines[-1].endswith("\n") else ""
        for line in lines[-HISTORY:]:
            show(json.loads(line))
        while True:
            pending += f.readline()
            if pending.endswith("\n"):
                show(json.loads(pending))
                pending = ""
            else:
                time.sleep(0.5)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
