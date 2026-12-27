---
name: request-review
description: Ask Codex (or Antigravity) for an independent review of committed work. Use after finishing a meaningful change and before showing it to the user.
---

If you are the reviewer, do not run this skill; just review.

1. Run the `verify-change` skill and commit.
2. Ask, naming the commits, the intent and what to look for:
   `.orchestra/ask.py codex --new --model gpt-6.3-astra --effort high "Review main~2..main. ..."`
   - Codex answers in the session open in its pane, so the user can watch.
   - `--new` starts without earlier context; leave it out to follow up.
   - `--background` starts a separate run with no earlier context, for fresh eyes.
   - `--write` lets Codex edit its own worktree. Read the diff before taking any of it.
   - Replace `codex` with `agy` for Antigravity.
3. Never include personal data from `example-docs/` or the app database.
4. Check each finding against the code. Fix real ones and say why others were rejected.
