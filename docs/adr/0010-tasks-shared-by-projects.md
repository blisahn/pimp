# 0010: Tasks can be linked to many projects

Status: Accepted, 2026-12-27. Supersedes 0006.

## Context
One transcript or language certificate serves many applications, and each application is
a project (ADR 0009).

## Decision
Model tasks and projects as many-to-many, across areas if needed. Completing a task
updates every linked project. A link can carry a note, because programs may ask for the
same document differently. Program-specific work is a task linked to one project.

## Consequences
- Shared work is entered and completed once.
- Deleting a project deletes only the tasks no other project uses.
