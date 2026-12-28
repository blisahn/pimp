# 0029: Remember the menu width and open Today on the daily list

Status: Accepted, 2026-12-29. Extends ADR 0014 and 0018.

## Context

Keeping the menu and both side panels open leaves little room for the page.
On Today, folded lists leave space unused and longer lists push the timeline down.

## Decision

Keep the main menu available at either width. Start expanded and remember icon
mode in local interface settings. Show full labels and available counts on hover
or focus. Number repeated area initials in menu order.

Open the task card on Today at startup. Give Today, Upcoming and Done separate
tabs with counts and a shared amount of space. Keep the saved folds for starred,
overdue and due today. Ignore old folds for Upcoming and Done so choosing either
tab always reveals its list. The core still assigns each task to one group and
the ring still measures starred tasks.

## Consequences

The page gains space without losing navigation. Area shortcuts can change when
areas are renamed or removed. Long task lists scroll inside the card. A user
returning to Upcoming or Done after restart needs to select that tab again.
