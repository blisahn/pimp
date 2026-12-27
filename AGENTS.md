# Agent guide

Read `docs/SPEC.md` for scope and `docs/adr/` for decisions before changing or reviewing code.

- Write code, comments, commit messages and docs in English. Talk to the user in Turkish.
- Do not build deferred features. Record new lasting decisions with the `write-adr` skill.
- Business rules and SQL belong in the Rust core, not in Tauri commands or React.
- `example-docs/` and the app database hold personal data. Do not commit or quote them, or
  send them to another agent. Use fictional data in fixtures, docs and prompts.
- Skills live in `docs/skills/`; `.claude/skills` and `.agents/skills` link there.

## When called through `.orchestra/ask.py`

- You are working in a separate worktree. Stay inside it; never open the main checkout,
  especially its `example-docs/`.
- For reviews, change nothing. Report real defects first, with `file:line` and a failure case.
  Say so plainly if you find none.
- Reply in Turkish; the user follows the conversation live. Start the final reply with two or three plain
  sentences on what now works, without file names or code terms. Details come after that.
- Do not commit. Claude reads and integrates your changes.
