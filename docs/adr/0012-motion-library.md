# 0012: Motion for interface animation

Status: Accepted, 2026-12-27

## Context
Fluid animation is a product goal. Rows that reorder, shared elements and exits are hard to
do with CSS alone. WebKitGTK is slower than Chromium at blur and large repaints.

## Decision
Use `motion` for layout, enter and exit animation, and CSS transitions for hover and focus.
Animate only transform and opacity. Do not animate or use backdrop blur.

## Consequences
- One more frontend dependency.
- Check smoothness in the real Linux window, not only in a browser.
