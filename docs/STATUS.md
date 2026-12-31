# Status

Read this first in a new session. Update it when a step finishes; keep it under 40 lines.

## Done
- Versions up to 0.9.2. What the app does is in `docs/SPEC.md`, why in `docs/adr/`.
- The installed app's database (`~/.local/share/dev.amos.pimp/pimp.db`) holds real data. Never import again or
  overwrite it, and never open it with a development build or the import tool. Window tests use a copy made
  from a read-only connection.
- Review of 0.9.1: 18 of 19 findings fixed in 0.9.2. Not fixed on purpose: undo compares values, so a value
  changed and changed back counts as unchanged.
- Named PIMP (Project Information & Management Platform) since 2026-12-28, before: Projelerim. On GitHub:
  `blisahn/pimp`; push only when asked.
- 0.10.0 to 0.12.0: chat inside the app (ADR 0020 to 0023, 0026, 0027), black theme, assistants
  that create areas (ADR 0024) and ask selectable questions (ADR 0025). Schema 5.
- 0.13.0 and 0.13.1: settings with a menu, stages sorted by dragging, collapsible left menu and Today
  tabs (ADR 0029), new chat page layout. Window test with Codex and Claude Code: `.orchestra/state/window/page.py`.
- Claude Code can write in the side pane when Codex has reached its limit (ADR 0028).

## Now
1. 0.15.1 (2026-12-29): macOS beta (ADR 0034), its disk image in releases, first start in the system's language.
   It opens on a real M3 Mac. Chat with real assistants, files and force quit are not confirmed there yet.
   A disk image sent through WhatsApp gets quarantine mark 0187, and macOS refuses to start the app (error -10810).
   Browser downloads (0083) start; `xattr -dr com.apple.quarantine` removes the mark.
2. Memory was measured on 0.14.0 (2026-12-29) and needs no work: about 250 MB idle, of which an empty WebKit window is
   163; 330 with a 200-message chat; under 400 during a reply; no leak in 100 rounds of all pages or 8 hours of
   polling replayed quickly. First paint in about half a second, idle processor use under 0.3% of one core.
3. Releases (ADR 0032): a `vX.Y.Z` tag builds a draft on GitHub. Linux and the macOS beta; Windows is next.
4. Proposed, not agreed: deadline notifications 7, 3 and 1 days before and on the day, also with the app closed, not for
   finished projects, with a switch in Settings.
5. Unanswered: a chat rule to save every used source in the project instead of listing sources in the answer.
6. One real API answer. It needs a key in Settings and is billed.
7. 0.16.0 (2026-12-31): assistant memory (ADR 0036, schema 6), chats keep their project (ADR 0035), hideable chat list.
   Window tests with Codex and Claude Code: `memory.py`, `read.py`, `propose.py` in `.orchestra/state/window/`.
   Memory over the two APIs was tested only against local servers. Skills may come later.
   Installed, and the user confirmed it with Claude Code. Open: does Codex propose a stated decision by itself since
   51d041d? Check with `rare.py` (its usage limit stopped the last run).

## Open
- The "Task completed" notice covers the chat composer for a few seconds when the panel is open. Seen while recording.
- Not agreed: row spacing, warning for "done" projects with open tasks, notifications, ChatGPT tunnel.

## Lessons
- Codex's sandbox cannot open sockets: tests with a local server run only here, so run them before trusting its report.
- Run window tests under `dbus-run-session`, or the single-instance check reaches an open app.
- Codex cannot open windows. Check visuals in WebKitGTK here: `WebKitWebDriver` with
  `TAURI_WEBVIEW_AUTOMATION=true` drives the release binary; MiniBrowser drives the Vite demo.
  Example with fictional data: `.orchestra/state/window/` (its bus.conf avoids a 25 s wait for desktop services).
- At 100% display scale, avoid fractional positions and text under 12px.
- The README's recordings come from `.orchestra/state/readme/`: `record.mjs` drives the built interface in Playwright's
  headless Chromium over a fictional core (`mock.js`), `encode.sh` writes WebP, `svg.py` draws the SVGs. Redo them after UI changes.
