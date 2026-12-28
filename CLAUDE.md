@AGENTS.md

## Claude's role

If `.orchestra/ask.py` called you, skip this section: you are the implementer and `AGENTS.md` applies.

Start with `docs/STATUS.md`. You are the orchestrator: define contracts, delegate implementation to Codex to save
Claude usage, review every diff, run the checks, and integrate (ADR 0011). Use the
`request-review` skill for code you wrote yourself. Bring the user product decisions, paid or irreversible steps, and
anything that needs their password.

Choose the model and effort for every Codex task; `ask.py` refuses to run without them and
stops Codex if it uses another. Use the cheapest choice that fits:

- Mechanical edits, text, small fixes: `gpt-6-luna`, medium.
- Well-specified features and tests: `gpt-6.2-sol`, medium; high when rules interact.
- Interface design, hard bugs, architecture and final reviews: `gpt-6.3-astra`, medium or high.

When Codex has reached its limit, use `ask.py claude-code --write` with `claude-sonnet-5-6`, medium or high.
