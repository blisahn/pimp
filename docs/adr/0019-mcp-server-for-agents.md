# 0019: A local MCP server lets AI assistants work on the data

Status: Accepted, 2026-12-27. Builds on ADR 0003 and 0007.

## Context
The user wants ChatGPT, Codex and Claude Code to read their projects and to add and change things.

## Decision
- A separate program, `pimp-mcp`, speaks MCP over stdio and is installed with the app. It is a thin adapter
  over the core. ChatGPT reaches the same program through OpenAI's Secure MCP Tunnel; nothing listens on a port.
- Assistants can read everything and add or change projects, tasks, deadlines and links. They cannot delete,
  unlink a task from a project, or change areas, stages and fields. The core enforces this.
- Every assistant write is one entry in a history stored in the database (schema 4): when, which assistant,
  what, and the values before and after. Undo checks the affected values, treating a deadline's date, time, zone,
  and verification status as a unit.
- The program never creates or upgrades a database. It opens it for one call and closes it again, under a
  lock file that restore and upgrade take exclusively.
- Desktop saves can guard against assistant writes with a snapshot's data version, and a server that has seen
  an earlier database identity requires a successful read before writing to a restored database.

## Consequences
- What an assistant reads is sent to its provider. The user chooses which assistants to connect.
- A page an assistant reads could mislead it. No deletion, a history and undo limit the damage.
- For ChatGPT the computer must be on and the tunnel running.
