# 0027: Share one conversation between the chat page and panel

Status: Accepted, 2026-12-28. Extends ADR 0020, 0021 and 0025.
Project selection and grouping superseded by 0035.

## Context

Finding an old answer across hundreds of conversations needs more space and
better navigation. A long answer should leave the rest of the history readable.

## Decision

Use the same thread and history list on the page and in the panel. Visiting
the page hides the panel without changing its preference. Track the one active
turn separately from the selected conversation. Other conversations are
read-only until that turn ends.

Group by the project name on the first user message, defaulting to General.
The page offers that choice before the first message. Keep the original name
across project edits and deletion. Rename a chat without changing its timestamp.

The Rust chat store caches the title, times, opening project and pending question
flag beside each private snapshot. Check the file stamp before reuse and rebuild
missing or stale summaries from the snapshot, including for older chats.
Search display text and titles in Rust with the core's Turkish spelling rules.
Delete the summary with the snapshot and retain the existing session cleanup.

## Consequences

Routine listing needs only small summaries. The first scan of old conversations
and text searches cost more. Summaries duplicate private metadata on disk.
Projects with the same stored name share a group. Unread indicators and unsent
drafts are local to the current window.
