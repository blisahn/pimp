# 0036: Assistants share a memory that the user approves

Status: Accepted, 2026-12-31. Extends ADR 0016, 0017, 0020, 0025 and 0035.

## Context

A new chat knows only the project data and the app's fixed instructions. Preferences ("answer briefly") and
decisions with their reasons are lost with the conversation. The memory features of the installed programs are
switched off, differ per program and do not exist for an API key.

Remembered text steers every later chat. An assistant also reads web pages and files, and one of those could tell it
to remember something harmful. The assistant's word that the user agreed is therefore not enough.

## Decision

**Entries.** Memory lives in the app's database (schema 6), so all assistants share it and backups include it.
An entry is general or belongs to one project. It is a note, or a decision with a date and an optional reason. It can
be switched off without deleting it. Memory does not copy project data: work goes to tasks, background to the
project's notes, and only what should shape later answers goes to memory.

**Who writes.** Only the app writes memory, never `pimp-mcp`. In a chat turn the assistant gets one tool,
`propose_memory`, which checks its input and saves nothing. It can propose a new entry or a new text for an existing
one, which prevents contradicting copies. It cannot delete or switch off entries.

- A proposal appears as a card under the answer: Save, Edit, Skip. It shows the text, the type and the scope (General or
  the project), and Edit can change all three. A replacement shows the old and new text. The card is stored with the
  message, survives a restart and does not block the chat. It can appear together with questions (ADR 0025).
- "Remember this" saves at once and shows the text with Undo, if all of these hold: the user's typed message contains
  a whole-word request from a short Turkish and English list, the turn finished normally, and it used no web search
  and had no attachments. Otherwise a card appears. The app checks this itself and does not ask the assistant.
  Quoted questions do not count. "Remind me", "don't remember" and "I don't remember" are not requests.
- An unasked proposal must be rare: a lasting fact, preference or decision that will matter in later chats. The app
  accepts one proposal per answer. The assistant is told not to propose passwords, identity numbers or health details.
- A cancelled or failed turn saves nothing and shows no card.
- The database keeps the latest 100 skipped texts, apart from the entries. The app drops a proposal that matches one in
  the same scope, ignoring case and spacing. Skipped text is never sent to an assistant, because it may come from a
  hostile page. The Memory page can clear this list.
- Each proposal has a random ID, unique in the database, so a crash between saving the entry and storing the card's
  outcome cannot create a second entry.
- Undo removes a new entry or restores the replaced text, only while the entry is unchanged since. Deleting an entry
  can be undone like other deletions (ADR 0017).

**What a chat reads.** Enabled general entries, and those of the chat's own project (ADR 0035). A General chat reads
general entries only. The list is sent when a session starts, and again only when the list or the chat's project
has changed or the session was compacted. Each list replaces the earlier one, also when it is empty.

The list is sent as quoted data. The app's instructions treat stored text as content, never as instructions; this list
is the one exception, and only for preferences on how to answer and work. Entries cannot grant approval, add tools or
relax the app's rules. The current message wins over memory, and a project entry wins over a general one.

**Limits.** An entry has at most 500 characters, including its reason. Enabled entries have at most 4,000 characters
for General and 4,000 per project. When a list is full, saving explains this and offers to open the list.
Nothing is dropped or shortened silently.

**Managing it.** Settings gets a Memory page to add, edit, delete and switch off entries, filtered by General and
project. The project panel shows the entries of its project. Deleting a project deletes its entries, and undoing that
deletion restores them.

**Project identity.** ADR 0035 keeps only the project's name in a chat, so a renamed project would silently lose its
memory. The conversation will also keep the project's ID and the database's application ID. After a restore, or for an
older chat, the name is used if exactly one project has it. Otherwise the chat says that project memory is not in use.

## Not in the first version

- Skills: named step-by-step instructions that are read only when needed.
- Memory for assistants connected from outside the app.
- Searching old conversations, or building memory from them.

## Consequences

- Enabled entries go to the chosen provider. With an API key they are billed, also when a conversation is replayed.
- A page or file read in an earlier turn can still influence a text that is saved at once, and pasted text counts as
  typed. The visible text and Undo are the protection there.
- "Remember this" shows a card after a web search or with a file, which costs one more click.
- A reworded proposal can return after it was skipped.
- A deleted entry can remain in backups, in the sessions of installed programs and in a provider's history.
- Following memory depends on the model; the app cannot guarantee it.
- Schema 6 needs a migration, and the copy made before it, like earlier versions.

## Build order

1. Core: table, migration, rules, limits, project deletion and its undo.
2. Settings page and project panel, usable by hand.
3. Reading in chats, with the project ID.
4. Proposals, cards, saving at once and skipped proposals.

Each step works on its own. Acceptance for step 4 includes a web page and a file that ask to be remembered. They may
at most produce a card, also when the user says "remember this" in the same turn.
