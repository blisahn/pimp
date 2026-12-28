# 0022: Persist provider API transcripts alongside display messages

Status: Accepted, 2026-12-28. Extends ADR 0020.

## Context

Direct API calls need the earlier provider items in their original order.
Display text omits signed thinking, search results, encrypted reasoning and
compaction blocks. Tool calls can change the database before the assistant
produces its final answer.

## Decision

- Keep the active API session in the same private, atomic conversation snapshot
  as the display history. Exclude provider transcripts and installed-program
  session information from the public serialization.
- Store provider items as JSON. Freeze the provider, model, system prompt and
  tools for the session. Start a new one from quoted display history when its
  configuration changes or stored OpenAI reasoning is rejected.
- Checkpoint the complete tool-use reply before the first call and each result
  before the next call. On recovery, close pending calls with an interruption
  result so the assistant can read the current data before deciding what to do.
- Call both providers over plain HTTP. We know of no official OpenAI library for Rust, and stored items must go
  back exactly as received, which the Anthropic library (beta) was not shown to guarantee.
- Request compaction during ordinary calls and retain the latest usable compaction
  boundary. Save a separate display notice with the answer.
- Use the Linux desktop Secret Service for direct API credentials. Use a
  per-turn HTTP runtime with fixed provider endpoints.

## Consequences

The raw transcript duplicates some display data on disk and is rewritten with
each snapshot. Compaction reduces the replay prefix while the display history
stays available. A crash between a database write and its saved tool result
leaves the result uncertain. The app reports that uncertainty and does not
replay the write. Raw provider events need protocol tests as each API evolves.
