/**
 * The official MCP TypeScript client against the built server, over both
 * real transports: stdio (the CLI started as a child process, as Claude
 * Desktop, Cursor and VS Code start it) and streamable HTTP.
 */
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHttpServer } from "../src/http.js";
import { html, startServer, type TestServer } from "./helpers.js";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

let site: TestServer;
beforeAll(async () => {
  site = await startServer({
    "/": html("<html><head><title>Hello</title></head><body><p>From the site</p></body></html>"),
  });
});
afterAll(async () => {
  await site.close();
});

function textOf(result: unknown): string {
  const first = (result as CallToolResult).content[0];
  return first && first.type === "text" ? first.text : "";
}

describe("stdio, with the built CLI", () => {
  it("initializes, lists the fetch tool, fetches, and refuses metadata", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "--ignore-robots-txt", "--allow-addresses", "127.0.0.1/32", "--allowed-ports", "any"],
      stderr: "pipe",
    });
    const client = new Client({ name: "interop-test", version: "1.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()?.name).toBe("safe-fetch-mcp");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["fetch"]);

      const ok = await client.callTool({ name: "fetch", arguments: { url: `${site.origin}/` } });
      expect(ok.isError).toBeFalsy();
      expect(textOf(ok)).toBe(`Contents of ${site.origin}/:\n# Hello\n\nFrom the site`);

      const meta = await client.callTool({
        name: "fetch",
        arguments: { url: "http://169.254.169.254/latest/meta-data/" },
      });
      expect(meta.isError).toBe(true);
      expect(textOf(meta)).toMatch(/^Refused \[NON_PUBLIC_ADDRESS\]/);
    } finally {
      await client.close();
    }
  });

  it("prints help and version", async () => {
    const { execFileSync } = await import("node:child_process");
    expect(execFileSync(process.execPath, [CLI, "--version"]).toString().trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(execFileSync(process.execPath, [CLI, "--help"]).toString()).toContain("--compat-tools");
  });
});

describe("streamable HTTP", () => {
  it("serves the official client statelessly on /mcp", async () => {
    const running = await startHttpServer(
      { ignoreRobotsTxt: true, allowAddresses: ["127.0.0.1/32"], allowedPorts: "any", compatTools: true },
      { port: 0 },
    );
    const client = new Client({ name: "interop-test", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(running.url)));
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("fetch_markdown");
      const ok = await client.callTool({ name: "fetch", arguments: { url: `${site.origin}/` } });
      expect(textOf(ok)).toContain("From the site");
      const refused = await client.callTool({
        name: "fetch",
        arguments: { url: "http://[::ffff:10.0.0.1]/" },
      });
      expect(refused.isError).toBe(true);
    } finally {
      await client.close();
      await running.close();
    }
  });

  it("refuses a foreign Host or Origin, other paths and other methods", async () => {
    const running = await startHttpServer({}, { port: 0 });
    const init = { jsonrpc: "2.0", id: 1, method: "ping" };
    const post = (headers: Record<string, string>) =>
      fetch(running.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify(init),
      });
    try {
      expect((await post({ origin: "https://evil.example" })).status).toBe(403);
      const { request } = await import("node:http");
      const status = await new Promise<number>((resolve, reject) => {
        const u = new URL(running.url);
        const req = request(
          { host: u.hostname, port: u.port, path: "/mcp", method: "POST", headers: { host: "evil.example" } },
          (res) => resolve(res.statusCode ?? 0),
        );
        req.on("error", reject);
        req.end("{}");
      });
      expect(status).toBe(403);
      expect((await fetch(running.url.replace("/mcp", "/other"))).status).toBe(404);
      expect((await fetch(running.url)).status).toBe(405);
      expect((await post({ origin: "http://localhost:5173" })).status).toBe(200);
    } finally {
      await running.close();
    }
  });

  it("needs a token to listen beyond loopback, and checks it", async () => {
    await expect(startHttpServer({}, { host: "0.0.0.0", port: 0 })).rejects.toThrow(/without a token/);
    const running = await startHttpServer({}, { port: 0, token: "test-token-123" });
    try {
      const call = (auth?: string) =>
        fetch(running.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(auth ? { authorization: auth } : {}),
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
      expect((await call()).status).toBe(401);
      expect((await call("Bearer wrong")).status).toBe(401);
      expect((await call("Bearer test-token-123")).status).toBe(200);
    } finally {
      await running.close();
    }
  });
});
