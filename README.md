<div align="center">

<img src="docs/images/logo.png" width="96" alt="PIMP logo">

# PIMP

**P**roject **I**nformation & **M**anagement **P**latform

### Every project. Every deadline. Nothing slips.

The project manager that lives on your computer, tells you what matters today,<br>
and comes with an AI assistant that actually does the work.

[**Get started**](#get-started) · [**Features**](#features) · [**Your data**](#your-data-stays-yours) · [**FAQ**](#faq)

![License: MIT](https://img.shields.io/badge/license-MIT-4b48d1)
![Platform: Linux](https://img.shields.io/badge/platform-Linux-4b48d1)
![Built with Tauri and Rust](https://img.shields.io/badge/built_with-Tauri_%2B_Rust-4b48d1)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-black.png">
  <img src="docs/images/chat-light.png" alt="The Today page with the next deadline, the to-do list and the assistant docked on the right">
</picture>

</div>

## Ten applications. One transcript. Zero panic.

Ordinary to-do apps fall apart when everything is connected. Ten applications need the same transcript, each with its own
rules, its own deadline and its own time zone. Soon you are tracking the tracker.

**PIMP gets it.** Do the work once, and it counts everywhere it is needed. Open the app, and the next thing to do is
already at the top.

## Features

### 💬 Say it. It's done.

*"Find the referee deadline and add it."* The assistant searches the web, updates your project and shows you exactly what
changed. Don't like it? **Undo, one click.**

- Press `Ctrl+J` anywhere. Float the chat or dock it to the side.
- Use the **Codex** or **Claude Code** you already have, on your existing plan. Or bring an OpenAI or Anthropic API key.
- It can read, add and edit. It can **never delete**, run commands or open your files.

### 🎯 Know what matters today

The closest deadline, front and center, with the days you have left. What is overdue, what is due today and what comes next
sit right beside it. Projects that are running late or at risk raise their hand before you ask.

### 📄 Do it once, tick it everywhere

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/documents-black.png">
  <img src="docs/images/documents-light.png" alt="Shared documents: two documents cover eleven project requirements">
</picture>

One document can serve many projects, and each project keeps its own note: *certified copy*, *12 pages at most*. Finish it
once, and progress moves in all of them.

### 🗂️ Four views, one truth

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-black.png">
  <img src="docs/images/board-light.png" alt="The board view with projects in their stages">
</picture>

Drag projects across the **board**, scan the **list**, see the months ahead on the **timeline**, or plan in the
**calendar**. It is always the same data, always up to date.

<table>
<tr>
<td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/timeline-black.png">
  <img src="docs/images/timeline-light.png" alt="The timeline view">
</picture></td>
<td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/calendar-black.png">
  <img src="docs/images/calendar-light.png" alt="The calendar view">
</picture></td>
</tr>
</table>

### ✨ And the details you will love

- **Honest deadlines.** Time zones are kept, and unverified dates are marked, never guessed.
- **Find anything** with `Ctrl+K`.
- **Light, dark and true black**, with five accent colors for light and dark.
- **English and Turkish**, switchable at any time.
- **Your stages, your fields.** Shape each area around the way you work.

## Your data stays yours

| | |
|---|---|
| 🔒 **No account** | Nothing to sign up for. Install it and start. |
| 💾 **Local first** | Everything is in one file on your computer, and works offline. |
| 🕐 **Daily backups** | Automatic. Go back to an earlier day from Settings. |
| 🤝 **AI on your terms** | Off until you use it. Your question and the project data it reads then go to the provider you chose, and nowhere else. |

## Get started

PIMP runs on Linux and is packaged as an RPM for Fedora. Build it with Rust, Node.js and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/):

```bash
git clone https://github.com/blisahn/pimp.git && cd pimp
npm ci
npx tauri build --bundles rpm
sudo dnf install ./target/release/bundle/rpm/PIMP-*.rpm
```

**Just curious?** `npm ci && npm run dev` opens a demo with sample data in your browser.

**Living in the terminal?** Give your assistant the same tools there:

```bash
claude mcp add pimp -- /usr/bin/pimp-mcp
codex mcp add pimp -- /usr/bin/pimp-mcp
```

## FAQ

**What does it cost?**
Nothing. PIMP is free and open source. The assistant uses your own Codex or Claude plan, or your API key, which the
provider bills per message.

**Can the assistant wreck my projects?**
It cannot delete anything, and every change it makes is listed with an undo button. If you edit something after it did, undo
refuses to overwrite your edit.

**Do I need AI to use it?**
No. Everything except the chat works without it.

**Mac or Windows?**
Not yet.

**Only for university applications?**
That is where it was born. Any set of projects with stages, shared work and deadlines fits.

## Under the hood

Rust core, SQLite storage, Tauri shell, React interface, and an MCP server that gives assistants a small, safe set of tools.
Read the [specification](docs/SPEC.md) and the [decisions](docs/adr/) behind it. Run the tests with `cargo test` and
`npm test`.

<div align="center">

---

**Stop tracking the tracker.** [Get started](#get-started)

[MIT licensed](LICENSE) · Screenshots show fictional data

</div>
