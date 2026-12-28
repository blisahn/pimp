# 0026: Keep chat in a collapsible right panel

Status: Accepted, 2026-12-28. Extends ADR 0014 and 0020.

## Context

Moving the conversation into a floating window was easy to mistake for closing it.
The user wants to reclaim space while keeping a reply or draft at hand.

## Decision

Keep the thread mounted and slide its fixed-width contents behind a 48 px strip.
The neighboring page resizes over 200 ms. Below 840 px the panel overlays it.
Respect reduced motion. Ctrl+J toggles the panel and Escape collapses it.
Remember only the open preference in local settings and ignore old docking values.

## Consequences

Collapse preserves scroll, question selections and drafts. The panel continues to
receive events and shows activity on the strip. Hidden content must stay out of
keyboard navigation. The strip takes some width even when chat is idle.
