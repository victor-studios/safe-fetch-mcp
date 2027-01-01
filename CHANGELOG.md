# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- robots.txt: a rule with many `*` wildcards could keep the server busy for minutes. Rules are now matched without backtracking.
- robots.txt: rules written with characters that a URL percent-encodes, such as `Disallow: /café/`, were ignored.
- robots.txt: a `Crawl-delay` or `Sitemap` line between two `User-agent` lines split the group, so the rules did not apply to the first agent.

## [0.1.1] - 2026-12-20

### Added

- `mcpName` in `package.json` (`io.github.victor-studios/safe-fetch-mcp`), so the package can be listed in the official MCP Registry. The server reports version 0.1.1; no other changes.

## [0.1.0] - 2026-12-18

### Added

- `fetch` tool with the reference MCP fetch server's arguments (`url`, `max_length`, `start_index`, `raw`), output text and paging.
- `fetch` prompt.
- `--compat-tools`: `fetch_html`, `fetch_markdown`, `fetch_text` and `fetch_json`, with `url`, `headers`, `max_length` and `start_index`.
- Every request and redirect hop goes through `createSafeFetch` from `@victor-studios/safe-redirect-check`: private, loopback, link-local, metadata and reserved addresses are refused in any spelling, with DNS checked at connection time.
- Limits on body size, per-hop and total time, and redirects; host allow and block lists; port and address options.
- robots.txt check for fetches the model starts.
- stdio and stateless streamable HTTP transports, with `Host` and `Origin` checks and an optional bearer token.

[Unreleased]: https://github.com/victor-studios/safe-fetch-mcp/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/victor-studios/safe-fetch-mcp/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/victor-studios/safe-fetch-mcp/releases/tag/v0.1.0
