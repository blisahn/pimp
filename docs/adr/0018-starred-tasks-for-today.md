# 0018: The user stars the tasks for today

Status: Accepted, 2026-12-27

## Context
With 20 projects and some weeks of backlog, Today listed 50 tasks and its ring showed 0/50. That
discourages instead of motivating.

## Decision
- A task can be starred. The progress ring and its celebration count only starred tasks.
- A star stays until the task is done or the star is removed. It does not expire at midnight.
- Today groups open tasks, each shown once: starred, overdue, due today, upcoming (other tasks of late or
  at-risk projects, then the next task of every other active project).

## Consequences
- The schema becomes version 3. The upgrade writes a backup first, like version 2 did.
- The core returns the groups, so the rule is the same for every client.
