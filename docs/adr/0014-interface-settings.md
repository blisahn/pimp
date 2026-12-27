# 0014: Language and theme are local interface settings

Status: Accepted, 2026-12-27

## Context
The user wants to choose the language (Turkish or English) and a light or dark theme.

## Decision
- Keep both in the web view's `localStorage`, not in the database. Defaults: Turkish, light.
- The accent color is a third such setting (2026-12-27): a fixed set of five, each checked for contrast in
  both themes, not a free color picker. Default: indigo. Status, stage and label colors never change with it.
- Translations are two typed dictionaries in the frontend, without a library. A missing key
  fails the type check.
- Text the user entered (areas, stages, fields, projects) is never translated.

## Consequences
- The core stays free of interface concerns; it returns error codes and the frontend words them.
- The settings are not part of a database backup.
- Every new interface text needs both languages.
