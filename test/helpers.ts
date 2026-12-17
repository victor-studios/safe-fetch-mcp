import { createSocket } from "node:dgram";
import { Resolver } from "node:dns";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ServerOptions } from "../src/options.js";
import { createServer as createMcpServer } from "../src/server.js";

export type Handler = (req: IncomingMessage, res: ServerResponse) => void;

export interface TestServer {
  port: number;
  origin: string;
  /** Paths requested, in order. */
  seen: string[];
  /** Request headers, in order. */
  headers: IncomingMessage["headers"][];
  route(path: string, handler: Handler): void;
  close(): Promise<void>;
}

/** An HTTP server on 127.0.0.1. Unknown paths answer 404. */
export async function startServer(routes: Record<string, Handler> = {}): Promise<TestServer> {
  const table = new Map(Object.entries(routes));
  const seen: string[] = [];
  const headers: IncomingMessage["headers"][] = [];
  const server = createServer((req, res) => {
    const path = req.url ?? "/";
    seen.push(path);
    headers.push(req.headers);
    const handler = table.get(path.split("?")[0] ?? path) ?? table.get(path);
    if (handler) return handler(req, res);
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    seen,
    headers,
    route: (path, handler) => void table.set(path, handler),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const html = (body: string, status = 200, extra: Record<string, string> = {}): Handler => {
  return (_req, res) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...extra });
    res.end(body);
  };
};

export const text = (body: string, type: string, status = 200): Handler => {
  return (_req, res) => {
    res.writeHead(status, { "content-type": type });
    res.end(body);
  };
};

export const redirect = (location: string, status = 302): Handler => {
  return (_req, res) => {
    res.writeHead(status, { location, connection: "close" });
    res.end();
  };
};

/** A `dns.lookup` replacement that answers from a table and fails every other name. */
export function fakeDns(table: Record<string, string | string[]>): LookupFunction & { calls: string[] } {
  const calls: string[] = [];
  const lookup = ((hostname: string, options: unknown, callback: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    const all = typeof options === "object" && options !== null && (options as { all?: boolean }).all;
    calls.push(hostname);
    const entry = table[hostname];
    if (entry === undefined) {
      const err = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
      process.nextTick(() => cb(err, all ? [] : ""));
      return;
    }
    const answers = (Array.isArray(entry) ? entry : [entry]).map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
    process.nextTick(() =>
      all ? cb(null, answers) : cb(null, answers[0]?.address ?? "", answers[0]?.family ?? 4),
    );
  }) as LookupFunction & { calls: string[] };
  lookup.calls = calls;
  return lookup;
}

/**
 * A real DNS server on 127.0.0.1 (UDP) whose A answers come from `answer`,
 * called with the query count. TTL 0, as a rebinding attacker would use.
 * `lookup` resolves through it with `dns.Resolver`, never the system resolver.
 */
export async function startDnsServer(answer: (name: string, count: number) => string): Promise<{
  lookup: LookupFunction;
  queries: string[];
  close(): Promise<void>;
}> {
  const socket = createSocket("udp4");
  const queries: string[] = [];
  socket.on("message", (msg, rinfo) => {
    let offset = 12;
    const labels: string[] = [];
    while (offset < msg.length) {
      const len = msg[offset] ?? 0;
      if (len === 0) break;
      labels.push(msg.subarray(offset + 1, offset + 1 + len).toString("ascii"));
      offset += len + 1;
    }
    const questionEnd = offset + 5;
    const qtype = msg.readUInt16BE(offset + 1);
    const name = labels.join(".").toLowerCase();
    const header = Buffer.alloc(12);
    msg.copy(header, 0, 0, 2); // id
    header.writeUInt16BE(0x8180, 2); // response, recursion desired + available, NOERROR
    header.writeUInt16BE(1, 4); // one question
    const question = msg.subarray(12, questionEnd);
    if (qtype !== 1) {
      header.writeUInt16BE(0, 6);
      socket.send(Buffer.concat([header, question]), rinfo.port, rinfo.address);
      return;
    }
    queries.push(name);
    const ip = answer(name, queries.length);
    header.writeUInt16BE(1, 6); // one answer
    const record = Buffer.alloc(16);
    record.writeUInt16BE(0xc00c, 0); // pointer to the question name
    record.writeUInt16BE(1, 2); // A
    record.writeUInt16BE(1, 4); // IN
    record.writeUInt32BE(0, 6); // TTL 0
    record.writeUInt16BE(4, 10);
    ip.split(".").forEach((part, i) => {
      record.writeUInt8(Number(part), 12 + i);
    });
    socket.send(Buffer.concat([header, question, record]), rinfo.port, rinfo.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers([`127.0.0.1:${port}`]);

  const lookup = ((hostname: string, options: unknown, callback: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    const all = typeof options === "object" && options !== null && (options as { all?: boolean }).all;
    resolver.resolve4(hostname, (err, addresses) => {
      if (err) return cb(err, all ? [] : "");
      const answers = addresses.map((address) => ({ address, family: 4 }));
      if (all) cb(null, answers);
      else cb(null, answers[0]?.address ?? "", 4);
    });
  }) as LookupFunction;

  return {
    lookup,
    queries,
    close: () => new Promise((resolve) => socket.close(() => resolve())),
  };
}

/** The official MCP client, connected in memory to a fresh server. */
export async function connect(options: ServerOptions = {}): Promise<{
  client: Client;
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult & { text: string }>;
  close(): Promise<void>;
}> {
  const instance = createMcpServer(options);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await instance.server.connect(serverSide);
  await client.connect(clientSide);
  return {
    client,
    async call(name, args) {
      const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
      const first = result.content[0];
      return { ...result, text: first && first.type === "text" ? first.text : "" };
    },
    async close() {
      await client.close();
      await instance.close();
    },
  };
}

/** Options that let the server reach the local test server, as if 127.0.0.1 were public. */
export const LOCAL: ServerOptions = {
  allowAddresses: ["127.0.0.1/32"],
  allowedPorts: "any",
  ignoreRobotsTxt: true,
};
