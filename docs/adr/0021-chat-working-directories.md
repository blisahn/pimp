# 0021: Give each installed assistant a private working directory per conversation

Status: Accepted, 2026-12-28. Builds on ADR 0020.

## Context
Claude Code resumes sessions within a project. Its documented local cleanup command,
`claude purge`, removes the entire project's data. A shared project could erase
other conversations. A different temporary project each turn could break resume.

## Decision
The caller supplies a stable private working root outside source checkouts. The chat
crate creates an empty child directory for each conversation and program. It remembers
the exact Claude project and only asks Claude to purge it when the current root and
conversation still identify that same private directory. Codex supports deleting
individual threads through its protocol. Keep all known thread IDs across switches.

## Consequences
Keep the working root across launches. Moving it can prevent Claude resume or cleanup.
If the program cannot confirm deletion, return its name to the caller. Never search
assistant storage for files to remove. The app's own JSON files live separately.
