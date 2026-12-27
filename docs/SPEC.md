# Product spec

A local desktop app that shows the state of one person's projects, with shared
tasks that count toward several projects. `pimp` is a working title.

The first real use is managing master's applications across several countries.
Software project tracking comes later on the same core.

## Problems to solve

- Tasks get forgotten, priorities are unclear, and progress is hard to see.
- Many applications need the same documents, so the work looks bigger and more
  tangled than it is.
- Deadlines differ in precision and time zone, and some are unconfirmed.

## Core model

| Concept | Meaning |
|---|---|
| Area | Groups projects of one kind, e.g. "Master's 2027", and owns their ordered stages |
| Project | One program now, not one university: a university can have several, each with its own requirements; one app or product in a later software area |
| Task | A piece of work linked to one or many projects; completed once. Each link can carry a note on what that program asks for |
| Deadline | Belongs to a project; a project can have several (application, referee) |
| Waiting | A note on a project about an expected reply; never a stage |
| Link | Official source or other URL on a project |

A deadline has a date, an optional time, an optional time zone, and a
verified/unverified flag. Never invent a missing time or zone: show it as missing.
Keep the original zone and also show the user's local time when it can be computed.

A stage can be marked closed (Submitted, Decided). Project health, first match wins:

1. **Done:** the stage is closed.
2. **Late:** any deadline has passed.
3. **At risk:** the earliest deadline is 14 days away or less and a task is open.
4. **On track:** anything else. No deadline is shown as such.

## Version 1

1. **Overview (home).** Every project with its stage, progress, next step, days left
   and health, most urgent first.
2. **Board.** Projects by stage: Researching, Preparing, Submitted, Decided. Drag to move.
   Waiting and unverified markers are visible.
3. **Calendar.** Month view with deadlines colored by country, plus a side panel with
   today's work and upcoming deadlines.
4. **Shared documents.** Each task linked to several projects, its state, and who needs it.
5. **Project detail.** Edit tasks, deadlines, links, notes and the waiting note.

Users can create, edit and delete areas, projects, tasks and deadlines. Stages can be
added, renamed, reordered and removed. Data persists locally and works offline.
The user's existing notes are imported locally; they never enter the repository.

## Look and feel

Friendly and visual, inspired by Huntr's board and Notion Calendar. Color, cards
and progress indicators are welcome. Avoid Linear's density and jargon, and avoid
a plain-document look like Things.

## Deferred

See `docs/BACKLOG.md`. The overview of all projects is no longer deferred; it is part of version 1.

## Out of scope for now

Payments, accounts, teams, mobile, budget tracking.

## Language

The interface is in Turkish. Code, comments and docs are in English.
