# Product spec

A local desktop app that shows the state of one person's projects, with shared
tasks that count toward several projects. The app is called PIMP: Project Information & Management Platform.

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
| Area | Groups projects of one kind, e.g. "Master's 2027", and owns their ordered stages and fields |
| Field | A detail an area keeps about its projects, e.g. university and country. One field per area can be colored (ADR 0013) |
| Project | One program now, not one university: a university can have several, each with its own requirements; one app or product in a later software area |
| Task | A piece of work linked to one or many projects; completed once. Each link can carry a note on what that program asks for |
| Deadline | Belongs to a project; a project can have several (application, referee) |
| Waiting | A note on a project about an expected reply; never a stage |
| Link | Official source or other URL on a project |
| Memory | A general or project-scoped note or dated decision that can be disabled. Stored in schema 6 (ADR 0036). |

A deadline has a date, an optional time, an optional time zone, and a
verified/unverified flag. Never invent a missing time or zone: show it as missing.
Keep the original zone and also show the user's local time when it can be computed.

A stage can be marked closed (Submitted, Decided). Project health, first match wins:

1. **Done:** the stage is closed.
2. **Late:** any deadline has passed.
3. **At risk:** the earliest deadline is 14 days away or less and a task is open.
4. **On track:** anything else. No deadline is shown as such.

## Version 1

The macOS beta supports Apple Silicon on macOS 13 or later (ADR 0034).
On macOS, the menu, search and chat shortcuts use Command in place of Ctrl.

The left menu toggles between full labels and a 52 px icon strip with Ctrl+B or
the button beside the brand. Remember the width locally. Icons show names and
available counts on hover and focus. Area tiles distinguish repeated initials.
Search, area management and settings remain available at either width (ADR 0029).

1. **Today (home).** A large countdown to the next deadline with that project's progress and the
   deadlines after it, a task card, a seven-day completion chart and a 12-week timeline.
   The task card opens on Today with starred, overdue and due-today groups. Upcoming and Done
   (finished today) have their own tabs. Each tab shows a count and supports arrow keys.
   Lists scroll inside the card. The ring counts only starred tasks (ADR 0018 and 0029).
2. **Projects.** One page with four views (ADR 0015), filtered by area, health and hidden finished projects.
   The page title is the area picker. The page opens on the last chosen area, at first the first one; "All areas"
   is an option (ADR 0030). The late list on Today shows every area once without changing the choice:
   - **List** (default): compact rows grouped by stage, most urgent first: name, subtitle field,
     colored field, health, deadline, progress and next step.
   - **Board:** projects by stage; drag to move.
   - **Timeline:** the next 12 weeks. A bar runs to each project's next deadline and fills with
     progress; diamonds are its later deadlines, dots are dated tasks, and a legend explains them. Late and undated projects stay visible.
   - **Calendar:** a month grid. Deadlines are events that show the project, stage, health and
     progress, colored by the area's colored field. Dated tasks appear more quietly. Events are
     not draggable, because deadlines are set by the institution.
3. **Shared documents.** Each task linked to several projects, its state, who needs it and what each
   asks for, with a summary of how many needs are met.
4. **Project panel.** Opens beside any page. Edit tasks, deadlines, links, notes and the waiting note.
   Add a task by typing its name, and change the stage in place.
   Manage this project's memory with the same controls as in Settings. New entries default to this project.
5. **Search.** Ctrl+K finds a project, task or page from anywhere.
6. **Settings.** At the bottom of the side panel: language (the first start follows the system: Turkish, or English for any other), light, dark or black theme, accent color for light and dark (ADR 0014),
   and backups: the last one, and restoring an earlier day (ADR 0016).
   Memory lists General first, then projects by name. Filter by scope, add or edit notes and dated
   decisions with optional reasons, switch entries on or off, and delete with undo. Counters show
   the 500-character entry limit and 4,000 enabled characters per list (ADR 0036).
   When proposals have been skipped, show the count and an option to clear the list. Keep the
   latest 100 skips across all scopes. No assistant receives the skip list.
7. **Assistants.** ChatGPT, Codex and Claude Code can read, add and change data through `pimp-mcp`, never delete.
   Assistants may create an area with 1 to 8 stages and up to 8 fields. Only the user can edit them.
   If no area fits, chat asks first unless the user already requested a new area. An assistant's changes
   can be undone one by one. Undoing an area requires it to be empty and unchanged (ADR 0019 and 0024).
8. **Chat.** Use the same tools from the chat page or right panel through the installed Codex or
   Claude Code on the user's plan, or through the OpenAI or Anthropic API with the user's key (ADR 0020 to 0023).
   The assistant has only the project tools and web search. Changes apply at once; each answer lists its own changes
   with undo. Chat shows working notes, tool steps and formatted answers in order as they arrive.
   An answer can end with up to four questions with single or multiple choices. The user can select
   options, write an answer, skip or send a normal message. Questions remain available after restart
   or switching assistants. No turn waits for input (ADR 0025).
   A list beside the assistant chooses its model, remembered per assistant: the program's own default
   first, or one of its models. An API shares this choice with Settings. A change applies to the next
   message of the same conversation and waits while a reply runs. A refused model returns the message
   to the draft, and a model that is gone falls back to the default with a note (ADR 0031).
   Pick, drop or paste images, PDFs, Word documents and plain text into a message. A message can contain
   files alone. Images are redrawn to remove camera metadata. Word files are shared as text, and Codex
   receives PDF text and pictures of the first pages. File names are searchable. Files stay privately
   with the conversation until it is deleted. Rejected files return to the draft with the message.
   An API bills for files again when they are replayed (ADR 0033).
   Ctrl+J toggles the panel and Escape collapses it to a strip with new chat and reply indicators.
   The app remembers the panel state. Collapse preserves drafts, choices and scroll position.
   Below 840 px the expanded panel covers the page (ADR 0026).
   The chat page replaces the panel while open and keeps the same conversation. On either surface,
   choose a project or General for the next message. Only an unsent panel chat defaults to the open
   project. A started chat keeps its chosen project until another choice is sent. The composer stays
   at the bottom. Switching conversations preserves each draft, pending project choice and reading
   position for the session. Both history lists group conversations by their saved project name,
   newest first, and support search in titles and messages, rename and confirmed deletion (ADR 0035).
   Chats keep the project ID and database application ID alongside the name. A renamed project uses its
   current name. After a restore or for an older chat, the saved name must match exactly one project.
   A deleted project in the same database keeps its saved name. The picker distinguishes projects
   with the same name by area and shows when a saved project cannot supply memory.
   All four assistants receive enabled General memory and, when resolved, the chat project's enabled
   memory. The app supplies the list as quoted JSON at session start, after a change, and on the
   turn after compaction. Each list replaces the previous one. Memory guides preferences for how
   to answer and work, with the current message first and project memory ahead of General (ADR 0036).
   Only during a chat turn, `propose_memory` can suggest a lasting note or decision, including a
   replacement by entry ID. The tool writes nothing. Show the first valid completed proposal under
   the answer, alongside any questions. Ignore duplicates and skipped texts in the same scope.
   Cancelled or failed turns produce no proposal. Save immediately only for an explicit Turkish
   or English request in the user's own message when there are no attachments and every tool
   step belongs to PIMP. Web searches and unknown tools always require review.
   Open cards show the scope, type, text, date, reason and any previous text. Save, edit or skip
   even on earlier messages. A full list links to Memory. A changed replacement can be saved
   as a new entry. Show the exact saved text with Undo until the user undoes it. Undo only
   affects unchanged entries. Keep outcomes across restarts and omit them and proposal content
   from quoted history. After skipping, start from quoted history to avoid replaying tool arguments.
   On the chat page, hide the history list to give the thread its space. The app remembers this
   preference, and the thread toolbar can restore the list or start a new chat and shows reply activity.
   Arrow keys move through chats, Enter opens, F2 renames and Delete asks for confirmation.
   One reply runs at a time. Other chats remain readable while it streams (ADR 0027).
   Answers with more than two changes show the count and bulk undo above expandable rows.
   Conversations stay on this computer until deleted and can be continued.

Users can create, edit and delete areas, projects, tasks and deadlines. Stages can be
added, renamed, reordered and removed, and so can an area's fields. Data persists locally and works offline.
Forms never drop typed text without asking. The last deletion can be undone (ADR 0017).
A new area starts from application stages or general ones, and area names are unique.
The user's existing notes are imported locally; they never enter the repository.

## Look and feel

Colorful and energetic, with compact rows and clear colored status pills. Color carries
meaning: the colored field, stage and health each have their own consistent treatment, always with
text or an icon. Avoid jargon and a plain-document look.

Motion makes the app feel fluid: it shows where things come from and go to, and confirms
actions. It stays short, never delays input, and respects reduced-motion settings.

## Deferred

See `docs/BACKLOG.md`. The overview of all projects is no longer deferred; it is part of version 1.

## Out of scope for now

Payments, accounts, teams, mobile, budget tracking.

## Language

The interface is in Turkish or English; Turkish is the default. Code, comments and docs are in English.
