# 0015: One projects page with several views, and a Today page

Status: Accepted, 2026-12-27

## Context
The user compared six interface styles in a separate prototype. They liked the clarity of a plain
list, the ease of a board, how readable a timeline is, and how motivating large progress tiles are.
They approved a blend of the four that also keeps the calendar and the shared documents.

## Decision
- The side panel holds Today, Projects, Shared documents, the areas and Settings. Choosing an area
  filters the Projects page.
- Projects is one page with four views of the same filtered data: list, board, timeline, calendar.
- A project opens in a panel beside the current page instead of replacing it.
- Today shows a countdown to the next deadline, today's progress and the tasks finished in the
  last seven days. Rust computes these numbers, like every other derived value.

## Consequences
- Filters and the open project survive a change of view.
- A new view needs no new navigation.
- The panel needs room, so it covers the page in narrow windows.
- Progress counts only finished tasks. No points or streaks that punish a missed day.
