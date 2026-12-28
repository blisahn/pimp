# 0023: Attribute chat writes in the history transaction

Status: Accepted, 2026-12-28. Extends ADR 0019 and 0020.

## Context

A chat reply links to the changes made during its turn. Other assistants can
write at the same time, and the chat can be cancelled after a tool commits.

## Decision

The chat records a random turn identifier and the database's application ID
with the saved reply before starting the assistant. All chat backends pass the
same turn identifier to their MCP server. The core stores it with the history
row in the transaction that changes the data (schema 5). The chat reads the
matching history IDs after the turn and can recover them on reopening an
interrupted reply. A restore assigns a new application ID, invalidating the
old links. Neither identifier is part of the desktop chat API.

## Consequences

No attribution file can be lost between a commit and cancellation. The
database has one extra nullable column and a partial index. The app must
upgrade an existing database before the new MCP server can use it.
