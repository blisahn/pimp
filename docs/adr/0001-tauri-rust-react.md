# 0001: Tauri with a Rust backend and React frontend

Status: Accepted, 2026-12-27

## Context
The app runs on the user's Linux desktop, should feel polished, and may get a web version.

## Decision
Use Tauri 2. Rust owns rules, calculations and storage. React and TypeScript only
render and call Rust commands.

## Consequences
- The backend is native, and much of the frontend can be reused on the web.
- Linux rendering uses WebKitGTK, which can differ from Chromium. Test there from day one.
- Qt/C++ might use less memory, but would slow UI work and make a web version harder.
