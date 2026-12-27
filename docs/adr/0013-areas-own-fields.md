# 0013: Areas own their project fields

Status: Accepted, 2026-12-27. Extends 0009.

## Context
Every project had a university and a country. Those make sense for applications, but not for
other areas such as a thesis. The interface also relied on them for subtitles and colors.

## Decision
- An area owns an ordered list of text fields, managed like its stages. A project stores one
  value per field of its area. A new area starts with no fields.
- At most one field per area is `colored`: its value is shown as a colored label and colors the
  project on the board. The first field that is not colored is the project's subtitle.
- Schema version 2 replaces the two fixed columns. The upgrade creates "Üniversite" and "Ülke"
  only in areas where a project uses them, and first copies the database file next to itself.

## Consequences
- A new kind of work needs no code change for its own details.
- Code must not depend on field names.
- Deleting a field deletes its values, so the interface asks first.
- Fields hold text only. Numbers, dates or choices would need a type column.
- An older app version cannot open an upgraded database.
