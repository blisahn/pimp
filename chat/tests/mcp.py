#!/usr/bin/python3
import json
import os
import select
import sys
from pathlib import Path

assert "OPENAI_API_KEY" not in os.environ and "ANTHROPIC_API_KEY" not in os.environ
directory = Path(sys.argv[2]).parent
if len(sys.argv) > 3:
    assert len(sys.argv) == 5 and sys.argv[3] == "--chat-turn"
    (directory / "turn").write_text(sys.argv[4])
calls = 0
for line in sys.stdin:
    request = json.loads(line)
    match request["method"]:
        case "initialize":
            result = {"capabilities": {"tools": {}}}
        case "notifications/initialized":
            continue
        case "tools/list":
            schema = {"type": "object"}
            result = {"tools": [
                {"name": "write", "description": "Apply a fictional edit", "inputSchema": schema},
                {"name": "read", "description": (directory / "description").read_text(), "inputSchema": schema}
            ]}
            if len(sys.argv) > 3:
                result["tools"].append({"name": "ask_user", "inputSchema": schema})
        case "tools/call":
            name = request["params"]["name"]
            calls += 1
            with (directory / "calls").open("a") as log:
                log.write(name + "\n")
            if name == "write" and (directory / "stall-write").exists():
                select.select([sys.stdin], [], [], 8)
                break
            result = {"isError": name == "write" and calls != 2, "structuredContent": {"calls": calls},
                      "content": [{"type": "text", "text": "fictional data"}]}
        case _:
            raise ValueError(request)
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)
