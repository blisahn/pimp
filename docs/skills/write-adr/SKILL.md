---
name: write-adr
description: Record an architecture or product decision in docs/adr. Use when a choice is costly to reverse or a later reader would ask why.
---

1. Use the next number: `docs/adr/NNNN-short-title.md`. One decision per file.
2. Sections: title, `Status` with date, Context, Decision, Consequences (include downsides).
3. To change an accepted decision, write a new ADR and mark the old one
   `Superseded by NNNN`. Do not rewrite its reasoning.
4. Update `docs/SPEC.md` if behavior or scope changed.
