# 0008: Claude orchestrates, Codex reviews

Status: Superseded by 0011, 2026-12-27

## Context
The user gives direction and wants to watch the agents talk. Splitting a small, tightly
connected app across agents costs more than it saves. The user's notes are private.

## Decision
- Claude plans, writes the main code, tests and integrates.
- Codex reviews independently and takes clearly bounded tasks. Antigravity is a backup.
- `.orchestra/ask.py` runs them in worktrees outside this folder and records each exchange.

## Consequences
- Ignored files, including `example-docs/`, do not exist in those worktrees.
- This is separation, not a hard block: a sandbox may still allow reads elsewhere on disk.
  Prompts and committed fixtures must therefore contain fictional data only.
- Reviewers see committed code, so commit before asking.
