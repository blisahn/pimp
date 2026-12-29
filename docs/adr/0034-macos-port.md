# 0034: Ship a macOS beta for Apple Silicon

Status: Accepted, 2026-12-29.

## Context

The desktop app and its MCP server need to run together on macOS. An app
started from the Dock inherits a system PATH, and macOS has neither the
Linux parent-death signal nor the desktop Secret Service.

## Decision

- Target Apple Silicon on macOS 13 or later. Build an unsigned beta in the
  distribution sense. Give the app and its bundled MCP executable ad-hoc
  signatures, with no Developer ID or notarization. Put the executable beside
  the app binary and use the same Application Support database from either.
- Start a watcher in its own process group before starting an assistant. Send
  it the assistant's group ID through a pipe. If the app is killed, the watcher
  receives EOF and kills the group. Serialize process launches to protect the
  pipe while it gets close-on-exec. On normal cleanup, signal the group and
  reap the watcher before reaping the assistant.
- Search the inherited PATH and known installation directories, including
  Homebrew, Volta, Bun and the newest NVM Node version. Running the user's
  shell would execute startup scripts with side effects and make discovery
  depend on shell configuration.
- Store direct API keys in the login Keychain through keyring's platform
  store. Linux continues to use Secret Service.

- A release runs the whole macOS workflow and adds its disk image to the same
  draft as the Linux packages. A failure there stops the draft (ADR 0032).

## Consequences

- Gatekeeper can block the first launch until the user explicitly allows the
  app to open. An ad-hoc signature can make the Keychain ask again after each
  update.
- If the app is killed between starting the assistant and sending its group
  ID, the watcher has no valid ID to act on and the assistant can survive.
