# 0004: Tailwind, shadcn/ui, dnd-kit and our own month calendar

Status: Accepted, 2026-12-27

## Context
The UI needs its own character, and ready-made kits such as MUI bring a strong look.

## Decision
Use Tailwind CSS and shadcn/ui, dnd-kit for the board, and a small month view of our own.

## Consequences
- Component code lives in the repository and can be changed freely.
- If hourly planning or drag-to-schedule is needed, consider FullCalendar.
