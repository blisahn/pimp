# 0007: Agents may add and update app data, not delete it

Status: Accepted, 2026-12-27. Implementation deferred until the MCP server.

## Context
The user wants local agents to keep projects current without losing data.

## Decision
Agents can read, add and update, but not delete. Their changes appear in a history
and can be undone. The shared core enforces this, not the MCP adapter.

## Consequences
- Every write will need to record who made it.
