# 0028: Claude Code writes code when Codex reaches its limit

Status: Accepted, 2026-12-28. Extends ADR 0011.

## Context
Codex's five-hour limit stopped a task before it was finished. The user suggested running
Claude Code in the side pane instead, with a lighter model than the orchestrator's.

## Decision
Codex stays the main implementer. When its limit is reached, `.orchestra/ask.py claude-code`
gives the task to Claude Code with a chosen model and effort, by default Claude Sonnet 5.6.
It has its own worktree and runs headless in Claude Code's sandbox, without the
orchestrator's memory or MCP servers. The side pane shows its live output.

## Consequences
- Work continues, but the worker spends the same Claude plan as the orchestrator.
- The user can watch this worker in the pane but not write to it.
- The orchestrator reviews the diff as it does for Codex.
