# 0028: Claude Code writes code when Codex reaches its limit

Status: Accepted, 2026-12-28. Extends ADR 0011.

## Context
Codex's five-hour limit stopped a task before it was finished. The user suggested running
Claude Code in the side pane instead, with a lighter model than the orchestrator's.

## Decision
Codex stays the main implementer. When its limit is reached, `.orchestra/ask.py claude-code`
gives the task to Claude Code with a chosen model and effort, by default Claude Sonnet 5.6.
It has its own worktree and runs in Claude Code's sandbox, without the orchestrator's
memory or MCP servers. Its normal screen opens in the side pane, so the user can watch,
answer or stop it. A hook reports the end of the turn to the orchestrator.

## Consequences
- Work continues, but the worker spends the same Claude plan as the orchestrator.
- Codex and Claude Code share one pane and take turns in it.
- The orchestrator reviews the diff as it does for Codex.
