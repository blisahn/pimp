# 0009: Areas group projects and own their stages

Status: Accepted, 2026-12-27. Supersedes 0005.

## Context
Each university program is a project of its own to the user, with its own tasks and
deadlines. One university can have several programs that ask for different documents.
Treating it as a card inside one big project hid that. Stages are still the same for
all applications, and different for software work.

## Decision
An area groups projects of one kind and stores their stages as data. A project is in one
stage of its area. "Waiting for a reply" is a note on the project, not a stage.

## Consequences
- The overview can list every project across areas.
- New kinds of work need a new area, not a schema redesign.
- Code must not depend on stage names; stages carry a closed flag instead.
- There is no separate "card" concept.
