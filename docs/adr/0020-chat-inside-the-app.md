# 0020: The chat runs the user's own assistant program

Status: Proposed, 2026-12-28. Builds on ADR 0007 and 0019.

## Context
The user wants to ask for changes without leaving the app, with Codex or Claude Code, or with an API key.
Changes apply at once and can be undone. Reading web pages and running with the user's rights, an assistant
could do more than work on projects.

## Decision
- The app starts the Codex or Claude Code program that the user installed and signed in to, unmodified. It never
  reads, stores or passes on their sign-in.
- The assistant gets `pimp-mcp` and web search, nothing else: no shell, no file access, no other MCP servers, no
  user or project configuration. It runs in an empty folder. If the program cannot be limited this way, the
  chat does not start.
- An API key is kept in the system keyring and given only to the same program, through its environment. The app
  has no assistant loop of its own.
- Writes go through `pimp-mcp`, so rules, history and undo stay as in ADR 0019.
- The conversation is kept in memory until the user starts a new one or closes the app. It is in neither the
  database nor its backups.
- The chat code lives in its own crate; the core stays free of processes and networks.

## Consequences
- Use counts against the user's plan, or is billed to the key.
- An API key still needs one of the two programs installed.
- Anthropic's terms allow a person to use the unmodified program with their own subscription, but want API keys for
  products built for others. OpenAI's pages neither forbid nor clearly allow it for a local app. Fine for personal
  use on this computer; check both again before giving the app to anyone else.
- Codex keeps a few built-in tools that cannot be removed, such as file edits; its read-only sandbox blocks them.
- An update of either program can change its options or output, so both need a test with the real program.
