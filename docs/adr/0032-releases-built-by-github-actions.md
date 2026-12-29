# 0032: Releases built by GitHub Actions, Linux first

Status: Accepted, 2026-12-29.

## Context

Until now the only way to get the app was to build it. The repository is becoming public, and macOS and Windows
should follow. Building on one developer's machine ties a package to that machine and cannot cover other systems.

## Decision

- Pushing a tag `vX.Y.Z` runs `.github/workflows/release.yml`. The tag must match the version in
  `src-tauri/tauri.conf.json`, and its message holds the release notes.
- The workflow runs the Rust and interface tests, builds the packages, installs each one in a clean container, and
  creates a draft with the packages and their SHA-256 sums. A person publishes the draft.
- Linux comes first: an RPM and a DEB, for x86-64. macOS is next, then Windows. A system is added only after someone
  has tried the package on a real machine.
- Only GitHub's own actions are used, and only the last job may write to the repository.

## Consequences

- A release needs no particular computer, and everyone can see how it was built.
- The container check covers installing and the MCP server, not the window.
- Packages are not signed. The sums show a damaged download, not who made it. macOS and Windows will warn about
  unsigned apps until certificates are bought.
- The chat depends on Unix process groups, file permissions and the Secret Service, so macOS and above all Windows
  need code changes first.
