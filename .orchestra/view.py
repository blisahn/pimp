#!/usr/bin/env python3
"""Follow an agent's log and show it in readable form."""
import sys
import time

from render import show

with open(sys.argv[1], encoding="utf-8", errors="replace") as log:
    log.seek(0, 0 if "--all" in sys.argv else 2)
    pending, last = "", None
    while True:
        pending += log.readline()
        if not pending.endswith("\n"):
            if "--once" in sys.argv:
                break
            time.sleep(0.3)
            continue
        line, pending = pending.rstrip("\n"), ""
        # Steps often repeat; an empty line after another adds nothing.
        if line != last:
            show(line)
        last = line
