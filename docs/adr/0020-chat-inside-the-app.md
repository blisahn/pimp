# 0020: The chat uses an installed assistant or an API key

Status: Accepted, 2026-12-28. Builds on ADR 0007 and 0019.

## Context
The user wants to ask for changes without leaving the app, with Codex or Claude Code, or with an API key.
Changes apply at once and can be undone. Reading web pages and running with the user's rights, an assistant
could do more than work on projects.

## Decision
- The user picks one of two ways in Settings; the chat screen is the same for both.
- **Installed assistant.** The app starts the Codex or Claude Code program that the user installed and signed in to, unmodified. It never
  reads, stores or passes on their sign-in.
- **API key.** The app calls the OpenAI or Anthropic API itself and runs the tool loop. The key is kept in the
  system keyring, never in the database, settings, logs or the web view, and is sent only to its provider.
- Either way the assistant gets the `pimp-mcp` tools and web search, nothing else: no shell, no file access, no
  other MCP servers, no user or project configuration. An installed program runs in an empty folder. If it
  cannot be limited this way, the chat does not start.
- The API loop starts `pimp-mcp` as an MCP client too, so the tools are described once.
- Writes go through `pimp-mcp`, so rules, history and undo stay as in ADR 0019.
- A conversation keeps its context, whichever way is used, also after the app was closed. With an API key the app
  sends the earlier messages and tool results again each time; an installed program continues its own session.
  When a conversation outgrows the model's limit, its oldest part is summarized and the chat says so.
- Conversations are saved on this computer in a file of their own, outside the database and its backups. The user
  can open an earlier one, delete one or start a new one. A new one knows nothing of the others.
- The chat code lives in its own crate; the core stays free of processes and networks.

## Consequences
- Use counts against the user's plan, or is billed to the key.
- Two ways mean more code: a tool loop for each provider's API, kept current as APIs and models change. The user
  chose this so that the chat also works without either program (2026-12-28).
- Anthropic's terms allow a person to use the unmodified program with their own subscription, but want API keys for
  products built for others. OpenAI's pages neither forbid nor clearly allow it for a local app. Fine for personal
  use on this computer; check both again before giving the app to anyone else.
- Codex keeps a few built-in tools that cannot be removed, such as file edits; its read-only sandbox blocks them.
- An update of either program can change its options or output, so both need a test with the real program.
- Long conversations cost more with an API key, because the earlier messages are sent again.
- Saved conversations hold project details in plain text, like the database. An installed program also keeps its own
  copy of a session; deleting a conversation must remove that copy too, or say that it could not.
