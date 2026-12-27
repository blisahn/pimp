# 0011: Codex writes most code, Claude directs and reviews

Status: Accepted, 2026-12-27. Supersedes 0008.

## Context
The user wants to spend less Claude usage and to watch the agents work. The user's notes
are private.

## Decision
- Claude defines the contract (types, rules, acceptance checks), reviews every diff, runs
  the checks and commits. Codex implements. Antigravity can take or review separate parts.
- Agents work in worktrees outside this folder, started with `.orchestra/ask.py`. The Codex
  pane may write there, without network access; Claude installs dependencies.

## Consequences
- Whoever wrote a change does not give its only review.
- Ignored files, including `example-docs/`, do not exist in the worktrees. This is
  separation, not a hard block: a sandbox may still allow reads elsewhere on disk, so
  prompts and fixtures must contain fictional data only.
- Agents see committed code only, so commit before asking.
