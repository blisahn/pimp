# 0024: Assistants may create areas

Status: Accepted, 2026-12-28. Extends ADR 0007 and 0019.

## Context

A new kind of work needs its own stages and fields. Putting it in an unrelated
area makes its progress misleading. Changing an existing area would affect
every project in it.

## Decision

Expose only creation. When no area fits, propose one and ask before creating
it unless the user already requested one. The core checks the name using the same Turkish and
ASCII spellings as search. It creates the area, its ordered stages and fields,
and one attributed history entry in a single transaction. Return all IDs so
the assistant can add projects in the same turn.

Undo requires an empty area with the same name, ordered child IDs, names and
flags. Undoing the projects first can make the area eligible again.

## Consequences

Schema 5 already stores item types as text. No migration is needed. The more
permissive spelling match in search can prevent an assistant from creating
two names the user considers distinct. Edits and deletion remain in the app.
