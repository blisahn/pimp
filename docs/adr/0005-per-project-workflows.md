# 0005: Workflows belong to projects

Status: Superseded by 0009, 2026-12-27

## Context
Applications and software work move through different stages. Waiting for a reply can
happen at any stage, even before an application is submitted.

## Decision
Store columns as data for each project. Templates only supply starting columns.
Model "waiting" as a label.

## Consequences
- New project types need no schema redesign.
- Code must not depend on column names.
- Only the applications template is built now.
