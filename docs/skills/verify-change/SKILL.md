---
name: verify-change
description: Check a change before committing or reporting it as done. Use after every code change.
---

1. Rust: run `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test`.
2. Frontend: run the type check, tests and build scripts in `package.json`.
3. UI changes: open the real Tauri window on Linux and look at the result.
4. Run `git status` and confirm no personal data or database file is staged.
5. Report what ran and what did not. Never describe a skipped check as passed.
