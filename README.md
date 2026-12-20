# safe-fetch-mcp

[![CI](https://github.com/victor-studios/safe-fetch-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/victor-studios/safe-fetch-mcp/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/victor-studios/safe-fetch-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/victor-studios/safe-fetch-mcp)

An MCP fetch server for AI agents that **will not fetch your internal network**. It has the same `fetch` tool as the reference MCP fetch server, the same arguments and the same output. Every request, and every redirect hop, is refused unless it goes to a public internet address.

```sh
npx -y @victor-studios/safe-fetch-mcp
```

## The problem

A fetch tool gives a model a way to make HTTP requests from your machine or your server. The URL comes from the model, and the model takes it from whatever it last read: a web page, an issue, an email, a document. Text planted there can ask it to fetch something like this:

```text
http://169.254.169.254/latest/meta-data/iam/security-credentials/   cloud credentials
http://localhost:8080/admin                                         a local dev server
http://2130706433/                                                  127.0.0.1, written as one number
http://[::ffff:10.0.0.1]/                                           a private address inside IPv6
https://harmless.example/r   →  302  →  http://10.0.0.5/            a redirect to the inside
```

This is server-side request forgery (SSRF), and MCP fetch servers have had it:

- **CVE-2025-65513:** SSRF in `zcaceres/fetch-mcp` (npm `mcp-fetch-server`) 1.0.2 and earlier, caused by incomplete URL validation ([SentinelOne](https://www.sentinelone.com/vulnerability-database/cve-2025-65513/)).
- **GHSA-hv85-774v-26fg:** SSRF in `auth-fetch-mcp` that allowed cloud credential theft. A follow-up, CVE-2026-49857, got past its private-IP check with IPv6-mapped loopback; fixed in 3.0.1 ([GitLab advisory](https://advisories.gitlab.com/npm/auth-fetch-mcp/GHSA-hv85-774v-26fg/), [INCIBE](https://www.incibe.es/en/incibe-cert/early-warning/vulnerabilities/cve-2026-49857)).
- **May 2026:** a Full Disclosure advisory reported SSRF in the reference `mcp-server-fetch` and in `playwright-mcp`, chained to cloud metadata credentials ([seclists.org](https://seclists.org/fulldisclosure/2026/May/22); one researcher's report). The reference server then added a private-address guard on 4 October 2026 ([modelcontextprotocol/servers#4838](https://github.com/modelcontextprotocol/servers/issues/4838)) and has fixed several gaps in it since, for example NAT64 addresses ([GHSA-66qx-2266-pmj6](https://github.com/modelcontextprotocol/servers/issues/5255)) and IPv6 site-local addresses ([GHSA-3rxj-6jhw-qfv7](https://github.com/modelcontextprotocol/servers/issues/5512)).

The IETF individual draft [MCP Security Considerations](https://datatracker.ietf.org/doc/html/draft-mohiuddin-mcp-security-considerations-00) (June 2026, not a standard) recommends checking the resolved IP at connection time, not following redirects by default, and checking every redirect hop again. safe-fetch-mcp checks at connection time and at every hop. It does follow up to 5 redirects by default, as the reference tool does; `--max-redirects 0` turns that off.

## What it refuses

With the defaults, each of these comes back as an error result, and nothing is contacted:

| Request | Result |
| --- | --- |
| `http://169.254.169.254/...`, `http://[fd00:ec2::254]/`, `http://100.100.100.200/` | `NON_PUBLIC_ADDRESS` |
| `http://localhost/`, `http://127.1/`, `http://[::1]/`, `http://0.0.0.0/` | `NON_PUBLIC_ADDRESS` |
| `http://2130706433/`, `http://0x7f000001/`, `http://0177.0.0.1/` (decimal, hex, octal) | `NON_PUBLIC_ADDRESS` |
| `http://[::ffff:127.0.0.1]/`, `http://[64:ff9b::a9fe:a9fe]/`, `http://[2002:a00:1::]/` (mapped, NAT64, 6to4) | `NON_PUBLIC_ADDRESS` |
| `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, link-local, `fc00::/7`, `fe80::/10`, `fec0::/10` | `NON_PUBLIC_ADDRESS` |
| A hostname whose DNS answers include any of the above | `NON_PUBLIC_ADDRESS` |
| A public URL that redirects to any of the above | `NON_PUBLIC_ADDRESS (at redirect hop ...)` |
| `file:`, `ftp:`, `gopher:`, `data:` | `PROTOCOL_NOT_ALLOWED` |
| Any port but 80 and 443 | `PORT_NOT_ALLOWED` |
| `https://user:pass@host/` | `CREDENTIALS_NOT_ALLOWED` |

The refusal is written for the model, so it knows not to try again:

```text
Refused [NON_PUBLIC_ADDRESS]: 169.254.169.254 is not on the public internet. It is or resolves to a private,
loopback, link-local, cloud metadata or reserved address, and this server only fetches public addresses.
Retrying will not help. Tell the user the URL points at a private or internal address.
```

Every case in the table is a test in [`test/ssrf.test.ts`](test/ssrf.test.ts), along with DNS rebinding through a real local DNS server that switches its answer to the metadata address with a TTL of 0.

## Setup

Node.js 20.18.1 or newer. The examples name the server `fetch`, so prompts and tool approvals written for the reference server still match.

### Claude Desktop

**Settings → Developer → Edit Config** opens `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows: `%APPDATA%\Claude\claude_desktop_config.json`). Add the server, then quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "fetch": {
      "command": "npx",
      "args": ["-y", "@victor-studios/safe-fetch-mcp"]
    }
  }
}
```

If you used the reference Python server before, this replaces `"command": "uvx", "args": ["mcp-server-fetch"]`.

### Cursor

In `.cursor/mcp.json` in a project, or `~/.cursor/mcp.json` for every project:

```json
{
  "mcpServers": {
    "fetch": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@victor-studios/safe-fetch-mcp"]
    }
  }
}
```

### VS Code (GitHub Copilot)

In `.mcp.json` at the workspace root, or `~/.copilot/mcp-config.json` for all workspaces:

```json
{
  "mcpServers": {
    "fetch": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@victor-studios/safe-fetch-mcp"],
      "tools": ["*"]
    }
  }
}
```

An older `.vscode/mcp.json` uses `"servers"` instead of `"mcpServers"`, with the same entry inside.

### Streamable HTTP

```sh
npx -y @victor-studios/safe-fetch-mcp --http --port 3000
```

This serves MCP statelessly on `POST http://127.0.0.1:3000/mcp`. Requests whose `Host` or `Origin` header is not local are refused, so a web page cannot reach the server through DNS rebinding. To listen on another address, set `SAFE_FETCH_MCP_TOKEN`; clients must then send `Authorization: Bearer <token>`.

## Tools

### `fetch`

The same tool as the reference [`mcp-server-fetch`](https://github.com/modelcontextprotocol/servers/tree/main/src/fetch):

| Argument | Type | Default | Meaning |
| --- | --- | --- | --- |
| `url` | string | required | URL to fetch. |
| `max_length` | integer, 1 to 999999 | 5000 | Characters to return. |
| `start_index` | integer, 0 or more | 0 | Return output starting at this character. |
| `raw` | boolean | false | Return the page without turning HTML into Markdown. |

HTML pages come back as Markdown, with the main article picked out by [Readability](https://github.com/mozilla/readability) when it finds one. Other text comes back as it is, with the reference server's note in front. Long output is paged the same way as in the reference server:

```text
Contents of https://example.com/long-page:
...the first 5000 characters...

<error>Content truncated. Call the fetch tool with a start_index of 5000 to get more content.</error>
```

There is also a `fetch` prompt (argument `url`) for when the user, not the model, asks for a page.

### Compatibility tools

With `--compat-tools` the server also offers `fetch_html`, `fetch_markdown`, `fetch_text` and `fetch_json`. These are the tool names of the npm servers `mcp-fetch-server` and `@tokenizin/mcp-npx-fetch`, with their arguments `url`, `headers`, `max_length` and `start_index`. The model may set ordinary request headers. It may not set `Host`, `Connection`, `Transfer-Encoding`, `Proxy-*` or similar framing and routing headers, and `Authorization` and `Cookie` are dropped when a redirect leaves the origin.

## Options

| Flag | Default | Meaning |
| --- | --- | --- |
| `--http`, `--host`, `--port` | stdio; `127.0.0.1`; `3000` | Serve streamable HTTP instead of stdio. |
| `--compat-tools` | off | Add the four compatibility tools. |
| `--ignore-robots-txt` | off | Do not check robots.txt before fetches the model starts. |
| `--user-agent <ua>` | `safe-fetch-mcp/<version> (+repo URL)` | User-Agent for every request. |
| `--max-length <n>` | 5000 | Default `max_length`. |
| `--max-response-bytes <n>` | 5242880 (5 MiB) | Body bytes read. A longer body is cut, and the output says so. |
| `--timeout-ms <n>` | 10000 | Wait for response headers, per hop. |
| `--total-timeout-ms <n>` | 30000 | The whole fetch: robots.txt, redirects and body. |
| `--max-redirects <n>` | 5 | Redirects followed. |
| `--allowed-hosts <list>` | none | Fetch only these hosts and their subdomains, at every hop. |
| `--block-hosts <list>` | none | Never fetch these hosts and their subdomains. |
| `--allowed-ports <list>` | `80,443` | Ports allowed, or `any`. |
| `--allow-addresses <list>` | none | Addresses or CIDRs to treat as public, such as one internal service you mean to expose. |
| `--block-addresses <list>` | none | More addresses or CIDRs to refuse, such as your own public admin panel. |

Like the reference server, fetches the model starts check the site's robots.txt first: rules for `safe-fetch-mcp`, then `ModelContextProtocol` (the reference server's token), then `*`. A robots.txt that answers 401, 403 or 5xx, or cannot be read, counts as "disallow"; a 404 counts as "allow". The `fetch` prompt skips the check, because the user asked for the page.

## How it works

Every request goes through [`@victor-studios/safe-redirect-check`](https://github.com/victor-studios/safe-redirect-check)'s `createSafeFetch`:

1. **URL policy first.** Scheme, port, credentials and blocked hosts are checked, and IP literals in any spelling are checked here, because no DNS lookup happens for them.
2. **DNS answers at connection time.** The connection's own lookup is checked: every answer must be public, and the socket connects to the answer that was checked. There is no second lookup for a rebinding server to answer differently.
3. **Every redirect is a new request.** Redirects are followed one hop at a time, and each `Location` goes through steps 1 and 2 again, and through `--allowed-hosts` if you set it.

On top of that the server caps the body at `--max-response-bytes` while it reads, stops at `--total-timeout-ms`, refuses image, audio, video, font and archive content types, and its refusal messages do not repeat a URL's user name or password.

## How it compares

All three servers below check their URLs now; pick by language and by the tool names your prompts use.

- **Reference [`mcp-server-fetch`](https://github.com/modelcontextprotocol/servers/tree/main/src/fetch)** (Python, run with `uvx`). It has refused private addresses by default since the October 2026 fix above, with `--allow-private-ips` to turn that off, and also offers `--proxy-url` and a `timeout_ms` argument that this server does not. If you run Python, keep it up to date and keep using it. safe-fetch-mcp is the same tool for setups that run Node through `npx`.
- **[`mcp-fetch-server`](https://github.com/zcaceres/fetch-mcp)** (`zcaceres/fetch-mcp`, Node). Version 2 lists SSRF protection with DNS pinning, plus proxy support, Readability and YouTube transcripts. Its tools are `fetch_html`, `fetch_markdown`, `fetch_readable`, `fetch_text`, `fetch_json` and `fetch_transcript`; `--compat-tools` here covers four of them.
- **[`@tokenizin/mcp-npx-fetch`](https://github.com/tokenizin-agency/mcp-npx-fetch)** (Node). Its 1.0.0 source passes the URL straight to `fetch` with no address check ([src/Fetcher.ts](https://github.com/tokenizin-agency/mcp-npx-fetch/blob/main/src/Fetcher.ts)), and the repository was last pushed in December 2024. On npm it was downloaded 9,083 times in the week before 18 December 2026. `--compat-tools` gives the same four tool names with the guard in front.

## Limits

- **Public is not harmless.** A public address can still be your own internet-facing admin panel. Use `--block-hosts` and `--block-addresses` for those.
- **No proxy support.** The server connects directly and does not read `HTTP_PROXY`. Through a proxy, the proxy would choose the destination and the address check would see only the proxy.
- **It does not run JavaScript.** Pages that build their content in the browser come back mostly empty. It does not follow `<meta refresh>` either.
- **It protects your network, not the model.** Fetched pages can still carry prompt injection. Treat fetched text as untrusted input.

## Library use

```ts
import { createServer, startHttpServer } from "@victor-studios/safe-fetch-mcp";

const { server } = createServer({ allowedHosts: ["docs.example.com"], compatTools: true });
// await server.connect(yourTransport);
```

## Related

[safe-redirect-check](https://github.com/victor-studios/safe-redirect-check) (the SSRF-safe fetch this server uses); [site-door](https://github.com/victor-studios/site-door) (let agents call your own backend safely).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## Licence

[Apache-2.0](LICENSE) © Victor Studios

Built by [Victor Studios](https://vstd.io).
