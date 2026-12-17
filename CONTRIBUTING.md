# Contributing

Thanks for helping. This server exists to stop a model from reaching private networks, so changes that touch what it may fetch get a careful review, and tests matter more than usual.

## Setup

```sh
git clone https://github.com/victor-studios/safe-fetch-mcp.git
cd safe-fetch-mcp
npm install
npm test
```

Before you open a pull request, run what CI runs:

```sh
npm run lint
npm run typecheck
npm test        # builds first, because the interop test starts dist/cli.js
```

`npm run format` fixes formatting.

## Security issues

If you have found a way to make the server fetch a non-public address, or to read something it should not, **do not open a public issue or pull request**. Follow [SECURITY.md](SECURITY.md).

The address rules themselves live in [safe-redirect-check](https://github.com/victor-studios/safe-redirect-check). A gap in which addresses count as public belongs there; this repository adds the MCP tools, limits, redirects and robots.txt on top.

## Tests must not touch the network

No test may contact a real host or use the system resolver. The suite uses:

- `startServer()` in `test/helpers.ts`: an HTTP server on `127.0.0.1` with routes you add;
- `fakeDns(table)`: a `dns.lookup` replacement that answers from a table and fails every other name;
- `startDnsServer(answer)`: a real UDP DNS server on `127.0.0.1`, for rebinding tests;
- `connect(options)`: the official MCP client connected in memory to a fresh server;
- `LOCAL`: options that treat `127.0.0.1` as public and allow any port, so a test can reach the local server on purpose;
- host names under `.test`, which cannot exist in public DNS.

When you test that something is refused, also assert that nothing was contacted (`target.seen`, `dns.calls` or `dns.queries`). A refusal that still connected is a bug.

## Tool compatibility

The `fetch` tool keeps the reference server's name, arguments, defaults and output text, so prompts written for it keep working. Please do not change those without an issue first. New behaviour goes behind an option.

## Code style

TypeScript strict, formatted by Biome. Add a line under "Unreleased" in `CHANGELOG.md` for user-visible changes. Please open an issue before proposing a new runtime dependency.

By contributing you agree that your contribution is licensed under the Apache License 2.0, as described in section 5 of the [LICENSE](LICENSE). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Response times

This project is maintained by a small team. We aim to reply to every issue and pull request within 7 days, often sooner; a full review of a larger change can take longer. Small, focused pull requests with a test are the quickest to review and merge.
