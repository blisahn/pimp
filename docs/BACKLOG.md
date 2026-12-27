# Backlog

Work agreed for later, so it is not forgotten. Nothing here is part of version 1.
When an item starts, move it into `docs/SPEC.md`; when a new idea is postponed, add it here.

## Next, after version 1

- [ ] MCP server so local agents can read, add and update, but not delete, with history
      and undo (ADR 0007)
- [ ] "Copy for AI" button: a project summary to paste into ChatGPT or Claude.ai
- [ ] Quick-add inbox with a keyboard shortcut
- [ ] Notifications for upcoming and overdue deadlines
- [ ] Time tracking: start/stop timer, estimate versus actual

## Later

- [ ] Software development template: its own stages, features and bugs, versions, GitHub links
- [ ] Job application tracking
- [ ] Direct access for ChatGPT and Claude.ai, probably through a remote MCP server
- [ ] Cloud sync, and a move from SQLite to PostgreSQL if it becomes multi-user (ADR 0002)
- [ ] Web version
- [ ] Hourly planning or drag-to-schedule in the calendar (ADR 0004)

## Agent tooling

- [ ] Show Claude's messages in the live Codex pane, and open the real Codex from `start.sh`
- [ ] `ask.py`: report files an agent changed even when its run fails or times out
- [ ] `ask.py`: detect a different repository placed at a stale worktree path
