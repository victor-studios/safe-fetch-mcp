#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseCli } from "./args.js";
import { startHttpServer } from "./http.js";
import { PACKAGE_VERSION } from "./options.js";
import { createServer } from "./server.js";

const HELP = `safe-fetch-mcp ${PACKAGE_VERSION}
An MCP fetch server that refuses private, loopback and cloud metadata addresses at every redirect hop.

Usage: safe-fetch-mcp [options]

Transport
  --http                     Serve streamable HTTP on POST /mcp instead of stdio
  --host <addr>              Address to listen on with --http (default 127.0.0.1)
  --port <n>                 Port to listen on with --http (default 3000)
                             A non-loopback --host needs SAFE_FETCH_MCP_TOKEN set; clients
                             then send "Authorization: Bearer <token>".

Tools
  --compat-tools             Also offer fetch_html, fetch_markdown, fetch_text and fetch_json
  --ignore-robots-txt        Do not check robots.txt before fetches the model starts
  --user-agent <ua>          User-Agent to send
  --max-length <n>           Default max_length in characters (default 5000)

Limits
  --max-response-bytes <n>   Read at most this many body bytes (default 5242880)
  --timeout-ms <n>           Per-hop wait for response headers (default 10000)
  --total-timeout-ms <n>     Whole fetch, redirects and body included (default 30000)
  --max-redirects <n>        Redirects to follow (default 5)

Network policy
  --allowed-hosts <list>     Only fetch these hosts and their subdomains (comma separated)
  --block-hosts <list>       Never fetch these hosts and their subdomains
  --allowed-ports <list>     Allowed ports, or "any" (default 80,443)
  --allow-addresses <list>   Addresses or CIDRs to treat as public, e.g. 10.0.0.5/32
  --block-addresses <list>   Extra addresses or CIDRs to refuse

  -h, --help                 Show this help
  -v, --version              Show the version
`;

async function main(): Promise<void> {
  let cli: ReturnType<typeof parseCli>;
  try {
    cli = parseCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`safe-fetch-mcp: ${(error as Error).message}\n\n${HELP}`);
    process.exit(2);
  }
  if (cli.help) return void process.stdout.write(HELP);
  if (cli.version) return void process.stdout.write(`${PACKAGE_VERSION}\n`);

  if (cli.http) {
    const token = process.env.SAFE_FETCH_MCP_TOKEN || undefined;
    const running = await startHttpServer(cli.options, {
      ...(cli.host !== undefined ? { host: cli.host } : {}),
      ...(cli.port !== undefined ? { port: cli.port } : {}),
      ...(token ? { token } : {}),
    });
    process.stderr.write(`safe-fetch-mcp listening on ${running.url}\n`);
    const stop = () => void running.close().then(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return;
  }

  const instance = createServer(cli.options);
  await instance.server.connect(new StdioServerTransport());
  const stop = () => void instance.close().then(() => process.exit(0));
  process.stdin.on("close", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error: unknown) => {
  process.stderr.write(`safe-fetch-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
