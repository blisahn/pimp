<div align="center">

<a href="#get-started"><img src="docs/images/banner.svg" width="100%" alt="PIMP: Every project. Every deadline. Nothing slips."></a>

<br><br>

The project manager that lives on your computer, tells you what matters today,<br>
and comes with an AI assistant that actually does the work.

<a href="#get-started"><img src="https://img.shields.io/badge/platform-Linux_%7C_macOS_beta-1a5fc4?style=for-the-badge&logo=linux&logoColor=white" alt="Platform: Linux, macOS beta"></a>
<a href="#under-the-hood"><img src="https://img.shields.io/badge/core-Rust-a84300?style=for-the-badge&logo=rust&logoColor=white" alt="Core: Rust"></a>
<a href="#under-the-hood"><img src="https://img.shields.io/badge/shell-Tauri-0a6b4b?style=for-the-badge&logo=tauri&logoColor=white" alt="Shell: Tauri"></a>
<a href="#your-data-stays-yours"><img src="https://img.shields.io/badge/data-local_first-b8236f?style=for-the-badge&logo=sqlite&logoColor=white" alt="Data: local first"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4b49d1?style=for-the-badge" alt="License: MIT"></a>

[**Get started**](#get-started) · [**Assistant**](#-say-it-its-done) · [**Shared work**](#-do-it-once-tick-it-everywhere) · [**Views**](#%EF%B8%8F-four-views-one-truth) · [**Your data**](#your-data-stays-yours) · [**FAQ**](#faq)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tour-dark.webp">
  <img src="docs/images/tour-light.webp" width="100%" alt="Recording: the assistant finds a referee deadline and adds it, then the last three tasks of the day are ticked off">
</picture>

<sub>Ask for a deadline. Watch it land in the project. Finish the day.</sub>

</div>

## Ten applications. One transcript. Zero panic.

Ordinary to-do apps fall apart when everything is connected. Ten applications need the same transcript, each with its own
rules, its own deadline and its own time zone. Soon you are tracking the tracker.

**PIMP gets it.** Do the work once, and it counts everywhere it is needed:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/shared-dark.svg">
  <img src="docs/images/shared-light.svg" width="100%" alt="Animation: one transcript is finished, and the progress of four projects moves">
</picture>

## Features

### 💬 Say it. It's done.

*"Plan my evenings this week."* The assistant reads your projects, asks when it needs to know more, and makes the changes
itself. Each answer lists exactly what changed. Don't like it? **Undo all, one click.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.webp">
  <img src="docs/images/chat-light.webp" width="100%" alt="Recording: the assistant asks two questions, adds three tasks, and all three are undone with one click">
</picture>

- **Always at hand.** `Ctrl+J` (`⌘J` on a Mac) opens it beside any page, or give it a page of its own.
- **Your assistant, your model.** Use the **Codex** or **Claude Code** you already have, on your existing plan, or bring an
  OpenAI or Anthropic API key. Switch models in the middle of a conversation.
- **It knows its limits.** It can read, add, edit and search the web. It can **never delete**, run commands or open your files.

### 📄 Do it once, tick it everywhere

One document can serve many projects, and each project keeps its own note: *certified copy*, *12 pages at most*. Finish it
once, and progress moves in all of them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/documents-dark.webp">
  <img src="docs/images/documents-light.webp" width="100%" alt="Recording: two shared documents are ticked off and eight project requirements are met">
</picture>

### 🗂️ Four views, one truth

Drag projects across the **board**, see the months ahead on the **timeline**, plan in the **calendar** or scan the **list**.
It is always the same data, always up to date.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/views-dark.webp">
  <img src="docs/images/views-light.webp" width="100%" alt="Recording: a project is dragged to Submitted, then shown on the timeline, in the calendar and in the list">
</picture>

### 🎨 Make it yours

Light, dark and true black. Five accent colors for light and dark. English and Turkish, chosen from your
system at first. Switch at any time.

<img src="docs/images/colors.webp" width="100%" alt="Recording: the app changes through its accent colors and themes">

### ✨ And the details you will love

| | |
|---|---|
| 🎯 **Know what matters today** | The closest deadline, front and center, with the days you have left. |
| 🚨 **Early warnings** | Projects that are late or at risk raise their hand before you ask. |
| 🌍 **Honest deadlines** | Time zones are kept. Unverified dates are marked, never guessed. |
| 🔎 **Find anything** | `Ctrl+K` (`⌘K` on a Mac) jumps to any project, task or page. |
| 🧩 **Your stages, your fields** | Shape each area around the way you work. |

## Your data stays yours

| | |
|---|---|
| 🔒 **No account** | Nothing to sign up for. Install it and start. |
| 💾 **Local first** | Your projects are in one file on your computer. Everything except the assistant works offline. |
| 🕐 **Daily backups** | Automatic. Go back to an earlier day from Settings. |
| 🤝 **AI on your terms** | Off until you use it. Your question and the project data it reads then go to the provider you chose. It may also search the web. |

## Get started

Download the file for your system from the [**latest release**](https://github.com/blisahn/pimp/releases/latest).

**Linux.** Install it from the folder you saved it in:

| | |
|---|---|
| **Fedora** | `sudo dnf install ./PIMP-*.x86_64.rpm` |
| **Ubuntu 24.04** or newer | `sudo apt install ./PIMP_*_amd64.deb` |

**macOS, beta.** For Macs with Apple silicon (M1 or newer) and macOS 13 or newer:

1. Open the `.dmg` file and drag PIMP to **Applications**.
2. Open PIMP. macOS stops it the first time, because the beta is not signed with an Apple certificate.
3. Go to **System Settings → Privacy & Security**, scroll down and choose **Open Anyway**. You only do this once per version.

Download the file with your browser from the releases page. A copy sent through a chat app such as WhatsApp may not open:
macOS then only says that PIMP "can't be opened".

<details>
<summary><b>Build it yourself</b></summary>

<br>

You need Rust, Node.js and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
git clone https://github.com/blisahn/pimp.git && cd pimp
npm ci
npx tauri build --bundles rpm   # or deb; on a Mac: app,dmg
```

The package is in `target/release/bundle/`.

</details>

> [!TIP]
> **Just curious?** In a clone of this repository, `npm ci && npm run dev` opens a read-only demo with sample data in your browser.

<details>
<summary><b>Living in the terminal?</b> Give your assistant the same tools there</summary>

<br>

```bash
claude mcp add pimp -- /usr/bin/pimp-mcp
codex mcp add pimp -- /usr/bin/pimp-mcp
```

On a Mac, use `/Applications/PIMP.app/Contents/MacOS/pimp-mcp` instead.

</details>

## FAQ

<details>
<summary><b>What does it cost?</b></summary>
<br>
Nothing. PIMP is free and open source. The assistant uses your own Codex or Claude plan, or your API key, which the
provider bills by usage.
</details>

<details>
<summary><b>Can the assistant wreck my projects?</b></summary>
<br>
It cannot delete anything, and every change it makes is listed with an undo button. If you edit something after it did,
undo refuses to overwrite your edit.
</details>

<details>
<summary><b>Do I need AI to use it?</b></summary>
<br>
No. Everything except the chat works without it.
</details>

<details>
<summary><b>Mac or Windows?</b></summary>
<br>
macOS is in beta, for Apple silicon. Please report what does not work. Windows is planned.
</details>

<details>
<summary><b>Only for university applications?</b></summary>
<br>
That is where it was born. Any set of projects with stages, shared work and deadlines fits.
</details>

## Under the hood

```mermaid
flowchart LR
  UI["🎨 React interface"] --> Core["🦀 Rust core"]
  UI <--> Chat["💬 Chat"]
  Chat <--> AI["🤖 Codex · Claude Code · APIs"]
  AI --> MCP["🧰 pimp-mcp<br/>read, add, edit"]
  MCP --> Core
  Core --> DB[("💾 SQLite<br/>one local file")]
  style UI fill:#4b49d1,color:#fff,stroke:none
  style Core fill:#a84300,color:#fff,stroke:none
  style Chat fill:#b8236f,color:#fff,stroke:none
  style AI fill:#1a5fc4,color:#fff,stroke:none
  style MCP fill:#0a6b4b,color:#fff,stroke:none
  style DB fill:#5b3fb8,color:#fff,stroke:none
```

Rust core, SQLite storage, Tauri shell, React interface, and an MCP server that gives assistants a small, safe set of tools.
Read the [specification](docs/SPEC.md) and the [decisions](docs/adr/) behind it. Run the tests with `cargo test` and
`npm test`.

<div align="center">

---

**Stop tracking the tracker.** [Get started](#get-started)

[MIT licensed](LICENSE) · <sub>Recordings show the real interface with fictional data and scripted answers</sub>

</div>
