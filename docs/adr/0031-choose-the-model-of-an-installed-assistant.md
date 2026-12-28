# 0031: Choose the model of an installed assistant

Status: Accepted, 2026-12-29. Extends ADR 0020.

## Context

An installed program always used its own default model. Only the API backends had a choice, in Settings.

## Decision

- The composer offers a model per assistant. The web view keeps the choice with the other settings. Default
  sends no model, so the program or the API catalog decides.
- Codex lists its own visible models through `model/list`. The app reads them outside the turn, once while it
  runs and again after a refusal.
- Claude Code has no command that lists models. The app offers its documented aliases: fable, opus, sonnet
  and haiku. The app never makes up a model name.
- A resumed session may keep the model it used before. When the user goes back to Default, the app names it
  on the next turn: `default` for Claude Code, and for Codex the configured model or the one its list marks
  as the default. The conversation remembers the last chosen model for this.
- A reply shows the model the program reports, never the requested alias.
- A program's refusal of a model is its own failure. It is recognized by the error code, and by the wording
  where there is no code.

## Consequences

The aliases need an update when Claude Code adds or removes one. Recognizing a refusal by its wording can
miss a changed message, which then shows as a general program failure. An older version of the app cannot
read a conversation that used a chosen model.
