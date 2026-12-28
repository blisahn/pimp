# Projelerim

A local desktop app that shows the state of your projects, with shared tasks that count toward several projects at
once. It was built to manage master's applications across several countries. The interface is in Turkish and English.

- **Today, list, board, timeline and calendar** views, with late and at-risk projects marked.
- **Shared documents:** one task can serve many applications, each with its own note.
- **AI assistants:** Codex and Claude Code can read, add and change data through a local MCP server, never delete.
  Their changes are listed and can be undone.
- **Chat in the app** through an installed Codex or Claude Code, or with your own OpenAI or Anthropic API key.
- **Local data:** everything is in one SQLite file on your computer, with daily backups. The chat sends your questions and
  the data the assistant reads to the provider you choose.

## Build

Linux only for now; the package is an RPM. You need Rust, Node.js and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
npm run dev                             # interface only, in the browser with demo data
npx tauri build                         # RPM in target/release/bundle/rpm/
cargo test && npm test
```

`npx tauri dev` opens the app with the same database as the installed one.

## Connect an assistant

```bash
codex mcp add projelerim -- /usr/bin/pimp-mcp
claude mcp add projelerim -- /usr/bin/pimp-mcp
```

## Structure

| Folder | Content |
|---|---|
| `core/` | Rules, SQLite storage, backups and history |
| `mcp/` | MCP server for assistants |
| `chat/` | Chat backends |
| `src-tauri/` | Desktop shell |
| `src/` | React interface |
| `docs/` | [Specification](docs/SPEC.md) and [decisions](docs/adr/) |

## License

[MIT](LICENSE)
