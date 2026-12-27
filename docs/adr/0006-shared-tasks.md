# 0006: Tasks can be linked to many cards

Status: Superseded by 0010, 2026-12-27

## Context
One transcript or language certificate serves many applications.

## Decision
Model tasks and cards as many-to-many. Completing a task updates the progress of
every linked card. Program-specific work is a task linked to one card.

## Consequences
- Shared work is entered and completed once.
- Deleting a card must not delete tasks that other cards still use.
