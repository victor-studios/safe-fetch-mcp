import { timingSafeEqual } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createFetcher } from "./fetcher.js";
import type { ServerOptions } from "./options.js";
import { createServer } from "./server.js";

export interface HttpOptions {
  /** Address to listen on. Default `127.0.0.1`. */
  host?: string;
  /** Port to listen on. Default 3000. `0` picks a free port. */
  port?: number;
  /**
   * Bearer token clients must send as `Authorization: Bearer <token>`.
   * Required when `host` is not a loopback address.
   */
  token?: string;
  /** Extra values accepted in the `Host` header, e.g. a name a reverse proxy uses. */
  allowedHostHeaders?: readonly string[];
  /** Extra `Origin` values accepted, e.g. `https://app.example`. */
  allowedOrigins?: readonly string[];
}

export interface RunningHttpServer {
  /** The MCP endpoint, e.g. `http://127.0.0.1:3000/mcp`. */
  url: string;
  server: Server;
  close(): Promise<void>;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const MAX_BODY_BYTES = 1024 * 1024;

function hostPart(hostHeader: string): string {
  if (hostHeader.startsWith("[")) return hostHeader.slice(1, hostHeader.indexOf("]"));
  return hostHeader.split(":", 1)[0] ?? "";
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function reply(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error("too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Serve MCP over streamable HTTP, statelessly, on `POST /mcp`. The `Host` and
 * `Origin` headers are checked so a web page cannot reach a local server
 * through DNS rebinding.
 */
export async function startHttpServer(
  serverOptions: ServerOptions = {},
  httpOptions: HttpOptions = {},
): Promise<RunningHttpServer> {
  const host = httpOptions.host ?? "127.0.0.1";
  const port = httpOptions.port ?? 3000;
  const token = httpOptions.token;
  if (!LOOPBACK.has(host) && !token) {
    throw new Error(
      `Refusing to listen on ${host} without a token. Set SAFE_FETCH_MCP_TOKEN, or listen on 127.0.0.1.`,
    );
  }
  const fetcher = createFetcher(serverOptions);
  const allowedOrigins = new Set(httpOptions.allowedOrigins ?? []);

  const http = createHttpServer(async (req, res) => {
    try {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path !== "/mcp") return reply(res, 404, "Not found. The MCP endpoint is /mcp.");

      const hostHeader = hostPart(req.headers.host ?? "").toLowerCase();
      const hostOk =
        LOOPBACK.has(hostHeader) ||
        hostHeader === host.toLowerCase() ||
        (httpOptions.allowedHostHeaders ?? []).some((h) => h.toLowerCase() === hostHeader);
      if (!hostOk) return reply(res, 403, "Host header not allowed.");

      const origin = req.headers.origin;
      if (origin !== undefined) {
        let originHost = "";
        try {
          originHost = new URL(origin).hostname.replace(/^\[|\]$/g, "");
        } catch {}
        if (!LOOPBACK.has(originHost) && !allowedOrigins.has(origin)) {
          return reply(res, 403, "Origin not allowed.");
        }
      }

      if (token) {
        const auth = req.headers.authorization ?? "";
        const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        if (!sameToken(given, token)) {
          res.setHeader("www-authenticate", "Bearer");
          return reply(res, 401, "Missing or wrong bearer token.");
        }
      }

      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return reply(res, 405, "Method not allowed. This server is stateless: use POST.");
      }

      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        return reply(res, 400, "The request body must be JSON, at most 1 MiB.");
      }

      const instance = createServer(serverOptions, fetcher);
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void instance.close();
      });
      await instance.server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) reply(res, 500, "Internal server error.");
      else res.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, host, () => resolve());
  });
  const address = http.address() as AddressInfo;
  const shownHost = address.family === "IPv6" ? `[${address.address}]` : address.address;
  return {
    url: `http://${shownHost}:${address.port}/mcp`,
    server: http,
    async close() {
      await new Promise<void>((resolve) => http.close(() => resolve()));
      http.closeAllConnections();
      await fetcher.close();
    },
  };
}
