# pimp-chat

Linux, blocking. Supply a stable, private (0700) working root outside repositories,
a separate storage directory, absolute paths to the database and `pimp-mcp`, and
assistant executable names or absolute paths in `Programs`. The root must be
reserved for chat. See ADR 0021 for why its paths matter for deletion.

Use `Programs::status` to probe without sending a prompt. The compatibility
baseline is the local CLI and schema inspected for this adapter (Claude Code
2.1.358 and Codex 0.180.0). A probe can also return an error, for example when
the effective configuration cannot be isolated. A ready status does not guarantee
that the thread or Claude init checks will pass.

Call `Conversations::new`, then `create` or `open`. Run `send` on a worker with
the conversation ID, an empty model string for the default, and an `AtomicBool`
that another thread can set to cancel. Return promptly from the event callback.
One writer holds the folder lock during a turn. Other writers get `WouldBlock`.
The returned conversation includes failed replies. Storage errors are I/O errors.
`delete` returns the programs whose copies could not be confirmed removed.

New sessions receive up to 64 KiB of prior messages as quoted JSON lines, newest
messages retained. This bounds replay after switching or losing a session. It does
not measure the model's token window. No automatic retry after a turn starts.

## Tests

Ordinary tests use Python 3.11+ fixtures. Only the ignored tests use real programs.
Each sends up to two turns, including an MCP overview read, and attempts cleanup.
Use a disposable database containing fictional data only.

```sh
cargo build -p pimp-mcp
PIMP_CHAT_TEST_DB=/absolute/path/to/test.db \
PIMP_CHAT_TEST_MCP="$PWD/target/debug/pimp-mcp" \
cargo test -p pimp-chat --test installed -- --ignored --test-threads=1
```
