# Product spec

A local desktop app that shows the state of one person's projects, with shared
tasks that count toward several cards. `pimp` is a working title.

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
| Project | Holds cards and its own ordered workflow columns |
| Card | One application now; a feature or bug in a later template |
| Task | A piece of work linked to one or many cards; completed once |
| Deadline | Belongs to a card; a card can have several (application, referee) |
| Label | "Waiting for reply" is a label, never a column |
| Link | Official source or other URL on a card |

A deadline has a date, an optional time, an optional time zone, and a
verified/unverified flag. Never invent a missing time or zone: show it as missing.
Keep the original zone and also show the user's local time when it can be computed.

## Version 1

1. **Applications board.** Columns: Researching, Preparing, Submitted, Decided.
   Cards show institution, country, days left, task progress (3/8), next step,
   and waiting and unverified markers. Cards can be dragged between columns.
2. **Calendar.** Month view with deadlines colored by country, plus a side panel
   with today's work and upcoming deadlines.
3. **Shared documents.** Each shared task, its state, and every card that needs it.
   Program-specific documents stay on their own card.

Users can create, edit and delete projects, cards, tasks and deadlines. Columns
can be added, renamed, reordered and removed. Data persists locally and works offline.
The user's existing notes are imported locally; they never enter the repository.

## Look and feel

Friendly and visual, inspired by Huntr's board and Notion Calendar. Color, cards
and progress indicators are welcome. Avoid Linear's density and jargon, and avoid
a plain-document look like Things.

## Deferred

- Overview of all projects as the home screen (useful once a second project exists)
- MCP server for local agents
- Time tracking: timer, estimate versus actual
- Quick-add inbox and deadline notifications
- "Copy for AI" project summary
- Software development template
- Remote access for ChatGPT and Claude.ai; cloud sync

## Out of scope for now

Payments, accounts, teams, mobile, budget tracking.

## Open questions

- Interface language. Code, comments and docs are in English.
