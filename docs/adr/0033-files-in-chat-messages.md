# 0033: Files travel inside a chat message

Status: Accepted, 2026-12-29. Extends ADR 0020 and 0022.

## Context

The user wants to show the assistant a document or a photo, for example an application guide or a letter. ADR 0020
gives the assistant no file access. Tried with the real programs on 2026-12-29: Claude Code takes images and PDFs in
a `stream-json` message with every tool off. Codex takes images in `turn/start`, but has no PDF input. Given a path
instead of the content, Codex shows that path to the model.

## Decision

- The user picks, drops or pastes files. Only their content goes to the assistant, inside the message. It still has
  no file tool, and never learns a path.
- Accepted: images, PDF, Word (`.docx`) and plain text. Word files are sent as their text only.
- The web view redraws images before they are stored, at most 2000 px on the long side. This also drops the camera's
  metadata, such as the place.
- Codex gets a PDF as its text and pictures of its first pages, 20 per message. The others get the PDF itself.
- Copies are kept privately beside the conversations, not in the database or its backups, and are deleted with the
  conversation. They do not become part of a project.
- An API transcript refers to a stored file. Its content is added only when a request is built. One request carries at
  most 30 MB of files and 100 PDF pages, within both providers' limits. Beyond that the session starts again from quoted
  history with the newest files, and the chat says so.
- The web view reads PDFs. Their text, page count and pictures are its claims; Rust only limits their size and number.
- File content is untrusted, like a web page. The tool limits, visible changes and undo stay the protection.

## Consequences

- The provider receives the whole file. With an API key, it is billed again on every message of the conversation.
- Conversations take more disk space. An older version of the app cannot read one that has files.
- Codex sees no pictures after the 20th page; the chat says so. Pictures and layout inside Word files are lost.
- pdf.js makes the app larger.
