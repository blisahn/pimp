# pimp-chat

Blocking. Supply a stable, private (0700) working root outside repositories,
a separate storage directory, absolute paths to the database and `pimp-mcp`, and
assistant executable names or absolute paths in `Programs`. The root must be
reserved for chat. See ADR 0021 for why its paths matter for deletion.

Use `Programs::status` to probe without sending a prompt. For installed programs, the compatibility
baseline is the local CLI and schema inspected for this adapter (Claude Code
2.1.358 and Codex 0.180.0). A probe can also return an error, for example when
the effective configuration cannot be isolated. A ready status does not guarantee
that the thread or Claude init checks will pass.

For desktop turns, call `Conversations::send_turn` with an existing conversation
ID or `None` to save a new conversation with its first message. The first event
carries the conversation ID. Run it on a blocking worker and pass an
`AtomicBool` that another thread can set to cancel. Return promptly from the
event callback. For a default model pass an empty string. `models()` exposes the
API model catalog and `Programs::choices` the models of an installed program
(ADR 0031).

The assistant reply includes the exact IDs of its committed history entries,
even after cancellation. Reopening a conversation resolves them against the
current database identity. Clear cached change cards after restoring a backup
before fetching or undoing history entries again.
One writer holds the folder lock during a turn. Other writers get `WouldBlock`.
The returned conversation includes failed replies. Storage errors are I/O errors.
`delete` returns the programs whose copies could not be confirmed removed.

New sessions receive up to 64 KiB of prior messages as quoted JSON lines, newest
messages retained. This bounds replay after switching or losing a session. It does
not measure the model's token window. Installed programs do not retry a turn
after it starts. Each backend receives the local date and open project as part of
the current user message.

## Attachments

Stage each file with `Conversations::attach` before sending. The binary frame
contains a 4-byte little-endian JSON header length, the UTF-8 header, the file
bytes, then the JPEG page pictures. The header has `name`, `size`, optional
`page_count` and `text`, and `pages` with each picture's byte length. The
web view supplies redrawn images and PDF text, page count and pictures. Rust
recognizes the file content and bounds the claimed PDF data without parsing the PDF.
Word extraction reads only `word/document.xml` and rejects DTDs.

Pass the staged IDs to `send` or `send_turn`. Each message may contain 10 files,
20 MB and 100 PDF pages. An image can be up to 3.5 MB, a PDF up to 10 MB and 50 pages,
a Word document up to 10 MB and a UTF-8 text file up to 1 MB. A PDF can carry up to
20 JPEGs of 1 MB each. Extracted text has a limit of 200,000 characters.
The staged IDs become part of the saved user message before a provider starts.
A provider rejection returns a saved reply with `FileRejected`. The same IDs are
available for a retry.

The UUID directories live under `files` beside `conversations`. They are
outside database backups. A separate store lock protects attachment ownership
while allowing staging during a reply. Startup removes unreferenced copies older
than 24 hours. A damaged conversation prevents automatic attachment deletion.
Discard removes staged files. Deleting a conversation removes its files when
no other conversation refers to them.

Installed Claude Code takes images and PDFs through stream JSON. Codex takes
images as data URLs. It gets PDF text and up to 20 page pictures across the whole
message. Quoted history can include earlier files within the limits and names
files that were left out.

## Direct API backends

Use `Backend::OpenAiApi` or `Backend::AnthropicApi` with the same calls. Set,
clear, or check a credential with the backend's `set_key`, `clear_key`, and
`key_exists` methods. These use Secret Service on Linux and the login Keychain on macOS. API status
checks the provider's model list and distinguishes absent and rejected credentials
from an unavailable keyring. A successful list call verifies access to that
endpoint. It does not establish that a specific model or billable request is
available.

The conversation file contains the private replay transcript. Serialization of
`Conversation` exposes only display data. Handle `Event::TextReplaced` by replacing
the full text, steps and note ranges together when OpenAI resolves inline citations. Sources are Markdown links in the text. Compaction notices are
also saved in the display message. A configuration change starts a new session
from the available quoted display history. Interrupted tool calls are reported
back without replaying the local operation.

The crate uses the OpenAI Responses API with `store: false` and the Anthropic
Messages API without server-side threads. Deleting an API conversation removes
the local file. Providers may retain API data for a period under their own rules.
[OpenAI data retention](https://developers.openai.com/api/docs/guides/your-data)
and [Anthropic data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention).

Both providers use raw JSON over HTTP, so that one loop serves both and blocks are
sent back exactly as received, including unfamiliar types.
Attachment references in user messages are expanded only when building a request.
When replay would exceed 30 MB of files or 100 PDF pages, the session starts over
from quoted history. It includes the new files and uses at most half the remaining
byte and page budgets for earlier files, newest first. Missing copies become notes
with the file names.

## Tests

Ordinary tests use Python 3.11+ fixtures and local fake HTTP servers on loopback.
The ignored `real_openai` and `real_anthropic` tests send billable requests with
credentials already provisioned in the desktop keyring. Run either explicitly
after authorization. The ignored `credential_store_across_processes` test writes
a fictional credential under a unique test service, reads it in a second process
and removes it. It requires an unlocked system credential store.

Only the ignored tests in `installed` use real programs.
Each sends up to two turns, including an MCP overview read, and attempts cleanup.
Use a disposable database containing fictional data only.

```sh
cargo build -p pimp-mcp
PIMP_CHAT_TEST_DB=/absolute/path/to/test.db \
PIMP_CHAT_TEST_MCP="$PWD/target/debug/pimp-mcp" \
cargo test -p pimp-chat --test installed -- --ignored --test-threads=1
```
