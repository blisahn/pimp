# 0035: A chat keeps its project

Status: Accepted, 2026-12-31. Extends ADR 0020 and 0027. Replaces the grouping
rule in ADR 0027. ADR 0036 supersedes the stored-by-name limitation.

## Context

A conversation can be reopened from the page or beside a different project.
Using the open project on the next turn can change where the assistant looks
for information or saves work, even though the conversation still shows its
original project.

## Decision

- Rust saves the conversation's project and uses it to group history. An
  older snapshot with no project field inherits its first message's context.
  Opening the snapshot requires no migration write. An explicit null is General.
- Both chat surfaces offer the same picker. Only a new, unsent panel chat can
  default to the open project. The page defaults to General. A pending choice
  belongs to its chat and takes effect when the next turn is saved.
- Each saved user message records the effective project and whether it
  changed. Each prompt names the effective project, including General, and
  gives it precedence over earlier turns. The assistant asks which project is
  meant when a message or file points to a different project, unless the user
  explicitly names it or the chat is General.

## Consequences

Projects are stored by name. A renamed or deleted project keeps its old label
until the user chooses again. Old transcripts can show differences between
recorded project names but cannot identify a switch to General from an empty
message context.
