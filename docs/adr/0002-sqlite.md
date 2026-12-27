# 0002: SQLite for local storage

Status: Accepted, 2026-12-27

## Context
Data is local and belongs to one user. PostgreSQL would need a server running beside the app.

## Decision
Store data in one SQLite file in the app data directory, never in the repository.
Keep all SQL inside the Rust core and use versioned migrations.

## Consequences
- No setup, works offline, simple backups.
- A networked, multi-user version should revisit PostgreSQL. Migration will take work.
