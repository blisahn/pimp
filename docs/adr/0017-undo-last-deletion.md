# 0017: The last deletion can be undone while the app is open

Status: Accepted, 2026-12-27

## Context
Using the app as a new user showed that a confirmed deletion was final, although a wrong click is easy.

## Decision
- The core keeps the rows removed by the last project, task, deadline or link deletion in memory and can
  put them back in one transaction, with the same ids. There is no trash and no schema change.
- A message with "Undo" appears after a deletion and after finishing a task.
- Areas, stages and fields keep only their confirmation.

## Consequences
- Undo ends when the app closes or something else is deleted. Older losses need a backup (ADR 0016).
- Undoing an assistant change clears the pending deletion undo only if it removes an item created by the assistant.
