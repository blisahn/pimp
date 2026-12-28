# 0016: Daily local backups, restored from inside the app

Status: Accepted, 2026-12-27

## Context
The database is the only copy of the user's data. They need backups they do not have to remember,
and a way back even when the database can no longer be opened.

## Decision
- The core writes one backup per local day, on the first read or before the first MCP write, to `backups/` beside the
  database, with `VACUUM INTO`. The newest 14 are kept.
- A failed backup never blocks the app. Settings shows the last backup and warns about a failure.
- Restoring first saves the current database as a separate copy (the newest 5 are kept), checks the
  chosen backup, then replaces the database with an exclusive lock and assigns the restored copy a new identity.
- Restore is also offered on the screen shown when the database cannot be opened.

## Consequences
- Backups are on the same disk: they cover mistakes and corruption, not a lost or broken disk.
- Interface settings are not included (ADR 0014).
- An older backup is upgraded by the normal migration when it is opened.
