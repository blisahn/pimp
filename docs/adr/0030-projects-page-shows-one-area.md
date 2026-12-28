# 0030: The Projects page shows one area at a time

Status: Accepted, 2026-12-29. Extends ADR 0015.

## Context

With a second area the page mixed unrelated projects, such as applications and
a holiday. The user wants to choose which area to see.

## Decision

The page title names the area and opens a list of areas with project counts.
Remember the choice in local interface settings and open the page on it, or on
the first area when there is no valid choice. Offer "All areas" when there are
at least two, for example to compare dates in one calendar. The areas in the
menu set the same choice. The menu marks Projects as the page and the area more
quietly. A link that needs every area, like the late list on Today, shows all
areas without changing the remembered choice.

## Consequences

The page stays about one subject. A late project in another area is not visible
here, so Today and its counts must keep covering every area.
