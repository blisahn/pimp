# 0025: Questions in chat end the turn

Status: Accepted, 2026-12-28. Extends ADR 0020 and 0022.

## Context

Installed programs and direct API sessions handle interactive prompts
differently. The user may leave a question unanswered, restart the app or
switch assistants before replying.

## Decision

Only a chat turn exposes `ask_user`. The tool validates its input and returns
immediately. The chat validates the arguments again and stores the last
successful set of questions with the answer, including it in quoted history.
The assistant ends the turn. A selection, custom answer or skip starts a new
turn as ordinary user text. The user can also send an unrelated message.

## Consequences

No process waits for a reply. Only the latest message can offer choices and
only while idle. Older cards keep the question titles. Unsent selections
are local to the window. Each provider adapter must capture tool arguments
and distinguish completed calls from failed or partial ones.

Each turn starts a fresh MCP server, including when resuming an installed session.
After a valid question the server rejects further writes in that turn. Direct API
sessions finish the current batch of tool results and stop before another request.
Answers quote each line of the assistant's question with `> `. Skipping grants no approval.
