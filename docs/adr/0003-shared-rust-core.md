# 0003: One Rust core behind every entry point

Status: Accepted, 2026-12-27

## Context
The desktop app will write data first; local agents (MCP) and remote chats may follow.

## Decision
Put rules and storage in a Rust crate that does not depend on Tauri. Entry points
are thin adapters over it.

## Consequences
- Rules are written and tested once, without starting the UI.
- Tauri commands contain no business logic.
