import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, fakeDns, html, LOCAL, redirect, startServer, type TestServer, text } from "./helpers.js";

const ARTICLE = `<!doctype html><html><head><title>Release notes</title></head><body>
<nav>menu</nav><main><article><h1>Release notes</h1>
<p>${"Version two adds paging, limits and a clear refusal for private addresses. ".repeat(8)}</p>
<h2>Changes</h2><ul><li>Paging</li><li>Limits</li></ul></article></main></body></html>`;

let server: TestServer;
let mcp: Awaited<ReturnType<typeof connect>>;

beforeAll(async () => {
  server = await startServer({
    "/article": html(ARTICLE),
    "/json": text('{"ok":true,"items":[1,2]}', "application/json"),
    "/markdown": text("# Already markdown\n\nBody.", "text/markdown; charset=utf-8"),
    "/plain-html": text(
      "<!DOCTYPE html><html><head><title>Odd</title></head><body><p>typed as text</p></body></html>",
      "",
    ),
    "/latin1": (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain; charset=iso-8859-1" });
      res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    },
    "/big": text("x".repeat(50_000), "text/plain"),
    "/missing": text("nope", "text/plain", 404),
    "/image": text("GIF89a", "image/gif"),
    "/hop1": redirect("/hop2", 301),
    "/hop2": redirect("/article", 302),
    "/loop": redirect("/loop"),
    "/slow": () => {}, // never answers
    "/headers": (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.headers));
    },
  });
  mcp = await connect(LOCAL);
});

afterAll(async () => {
  await mcp.close();
  await server.close();
});

describe("tool list", () => {
  it("offers fetch with the reference server's arguments, and read-only annotations", async () => {
    const { tools } = await mcp.client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["fetch"]);
    const tool = tools[0];
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual([
      "max_length",
      "raw",
      "start_index",
      "url",
    ]);
    expect(tool?.inputSchema.required).toEqual(["url"]);
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  });

  it("offers the fetch prompt", async () => {
    const { prompts } = await mcp.client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(["fetch"]);
  });
});

describe("fetch", () => {
  it("returns an HTML page as Markdown under the reference server's heading", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/article`, max_length: 100000 });
    expect(r.isError).toBeFalsy();
    expect(r.text.startsWith(`Contents of ${server.origin}/article:\n# Release notes`)).toBe(true);
    expect(r.text).toContain("## Changes");
    expect(r.text).not.toContain("menu");
  });

  it("pages with max_length and start_index", async () => {
    const url = `${server.origin}/article`;
    const first = await mcp.call("fetch", { url, max_length: 50 });
    const match = /start_index of (\d+)/.exec(first.text);
    expect(match?.[1]).toBe("50");
    const second = await mcp.call("fetch", { url, max_length: 50, start_index: 50 });
    expect(second.text).toContain("start_index of 100");
    const end = await mcp.call("fetch", { url, start_index: 1_000_000 });
    expect(end.text).toContain("No more content available.");
  });

  it("defaults max_length to 5000", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/big` });
    expect(r.text).toContain("start_index of 5000");
  });

  it("returns raw HTML with raw: true", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/article`, raw: true, max_length: 100000 });
    expect(r.text).toContain("Content type text/html cannot be simplified to markdown");
    expect(r.text).toContain("<article>");
  });

  it("returns non-HTML text raw with the reference prefix", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/json` });
    expect(r.text).toBe(
      `Content type application/json cannot be simplified to markdown, but here is the raw content:\nContents of ${server.origin}/json:\n{"ok":true,"items":[1,2]}`,
    );
  });

  it("passes Markdown through", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/markdown` });
    expect(r.text).toBe(`Contents of ${server.origin}/markdown:\n# Already markdown\n\nBody.`);
  });

  it("recognises HTML sent without a content type", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/plain-html` });
    expect(r.text).toContain("# Odd");
  });

  it("decodes the declared charset", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/latin1` });
    expect(r.text.endsWith("café")).toBe(true);
  });

  it("follows redirects", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/hop1`, max_length: 100000 });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain("# Release notes");
  });

  it("sends its own User-Agent", async () => {
    await mcp.call("fetch", { url: `${server.origin}/headers` });
    expect(server.headers.at(-1)?.["user-agent"]).toMatch(/^safe-fetch-mcp\/\d/);
  });

  it("reports HTTP errors, loops and binary content as errors", async () => {
    const missing = await mcp.call("fetch", { url: `${server.origin}/missing` });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/^Failed \[HTTP_ERROR\]: .* status 404/);

    const loop = await mcp.call("fetch", { url: `${server.origin}/loop` });
    expect(loop.isError).toBe(true);
    expect(loop.text).toMatch(/REDIRECT_LOOP|TOO_MANY_REDIRECTS/);

    const image = await mcp.call("fetch", { url: `${server.origin}/image` });
    expect(image.text).toMatch(/^Failed \[BINARY_CONTENT\]: .* image\/gif/);
  });

  it("rejects arguments outside the schema", async () => {
    const r = await mcp.call("fetch", { url: `${server.origin}/json`, max_length: 0 });
    expect(r.isError).toBe(true);
  });
});

describe("limits", () => {
  it("reads at most maxResponseBytes and says so", async () => {
    const small = await connect({ ...LOCAL, maxResponseBytes: 1000 });
    try {
      const r = await small.call("fetch", { url: `${server.origin}/big`, max_length: 100000 });
      expect(r.isError).toBeFalsy();
      expect(r.text).toContain("larger than 1000 bytes");
      expect(r.text).toContain("x".repeat(1000));
      expect(r.text).not.toContain("x".repeat(1001));
    } finally {
      await small.close();
    }
  });

  it("times out a server that never answers", async () => {
    const quick = await connect({ ...LOCAL, hopTimeoutMs: 300 });
    try {
      const started = Date.now();
      const r = await quick.call("fetch", { url: `${server.origin}/slow` });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^Failed \[TIMEOUT\]/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await quick.close();
    }
  });

  it("applies the total time limit too", async () => {
    const quick = await connect({ ...LOCAL, hopTimeoutMs: 10_000, totalTimeoutMs: 300 });
    try {
      const r = await quick.call("fetch", { url: `${server.origin}/slow` });
      expect(r.text).toMatch(/^Failed \[TIMEOUT\]/);
    } finally {
      await quick.close();
    }
  });

  it("stops after maxRedirects", async () => {
    const strict = await connect({ ...LOCAL, maxRedirects: 1 });
    try {
      const r = await strict.call("fetch", { url: `${server.origin}/hop1` });
      expect(r.text).toMatch(/^Failed \[TOO_MANY_REDIRECTS\]/);
    } finally {
      await strict.close();
    }
  });

  it("keeps to allowedHosts at every hop", async () => {
    const dns = fakeDns({ "docs.test": "127.0.0.1", "other.test": "127.0.0.1" });
    server.route("/bounce", redirect(`http://other.test:${server.port}/json`));
    const limited = await connect({ ...LOCAL, lookup: dns, allowedHosts: ["docs.test"] });
    try {
      const ok = await limited.call("fetch", { url: `http://docs.test:${server.port}/json` });
      expect(ok.isError).toBeFalsy();
      const off = await limited.call("fetch", { url: `http://other.test:${server.port}/json` });
      expect(off.text).toMatch(/^Refused \[HOST_NOT_ALLOWED\]/);
      const before = server.seen.length;
      const hop = await limited.call("fetch", { url: `http://docs.test:${server.port}/bounce` });
      expect(hop.text).toMatch(/^Refused \[HOST_NOT_ALLOWED\]: other\.test \(at redirect hop/);
      expect(server.seen.slice(before)).toEqual(["/bounce"]);
    } finally {
      await limited.close();
    }
  });
});

describe("robots.txt", () => {
  it("refuses a page the site's robots.txt disallows, and allows the rest", async () => {
    const site = await startServer({
      "/robots.txt": text("User-agent: *\nDisallow: /private\n", "text/plain"),
      "/private/page": html("<p>secret</p>"),
      "/public": html("<p>hello</p>"),
    });
    const polite = await connect({ ...LOCAL, ignoreRobotsTxt: false });
    try {
      const no = await polite.call("fetch", { url: `${site.origin}/private/page` });
      expect(no.isError).toBe(true);
      expect(no.text).toMatch(/^Refused \[ROBOTS_DISALLOWED\]/);
      expect(site.seen).toEqual(["/robots.txt"]);
      const yes = await polite.call("fetch", { url: `${site.origin}/public` });
      expect(yes.isError).toBeFalsy();

      // The fetch prompt is started by the user, so it does not check robots.txt.
      const prompt = await polite.client.getPrompt({
        name: "fetch",
        arguments: { url: `${site.origin}/private/page` },
      });
      const first = prompt.messages[0]?.content;
      expect(first?.type === "text" ? first.text : "").toContain("secret");
    } finally {
      await polite.close();
      await site.close();
    }
  });

  it("treats a missing robots.txt as allow-all and a 403 robots.txt as disallow", async () => {
    const missing = await startServer({ "/a": html("<p>a</p>") });
    const forbidden = await startServer({
      "/robots.txt": text("no", "text/plain", 403),
      "/a": html("<p>a</p>"),
    });
    const polite = await connect({ ...LOCAL, ignoreRobotsTxt: false });
    try {
      expect((await polite.call("fetch", { url: `${missing.origin}/a` })).isError).toBeFalsy();
      const r = await polite.call("fetch", { url: `${forbidden.origin}/a` });
      expect(r.text).toMatch(/^Refused \[ROBOTS_DISALLOWED\]: .* answered 403/);
    } finally {
      await polite.close();
      await missing.close();
      await forbidden.close();
    }
  });
});

describe("compatibility tools", () => {
  it("offers fetch_html, fetch_markdown, fetch_text and fetch_json when asked", async () => {
    const compat = await connect({ ...LOCAL, compatTools: true });
    try {
      const { tools } = await compat.client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "fetch",
        "fetch_html",
        "fetch_json",
        "fetch_markdown",
        "fetch_text",
      ]);
      const md = await compat.call("fetch_markdown", { url: `${server.origin}/article`, max_length: 100000 });
      expect(md.text.startsWith("# Release notes")).toBe(true);
      const raw = await compat.call("fetch_html", { url: `${server.origin}/article`, max_length: 100000 });
      expect(raw.text).toContain("<article>");
      const txt = await compat.call("fetch_text", { url: `${server.origin}/article`, max_length: 100000 });
      expect(txt.text).toContain("Release notes");
      expect(txt.text).not.toContain("<");
      const json = await compat.call("fetch_json", { url: `${server.origin}/json` });
      expect(JSON.parse(json.text)).toEqual({ ok: true, items: [1, 2] });
      const notJson = await compat.call("fetch_json", { url: `${server.origin}/article` });
      expect(notJson.isError).toBe(true);
    } finally {
      await compat.close();
    }
  });

  it("sends the model's headers, and drops Authorization and Cookie on a cross-origin redirect", async () => {
    const dns = fakeDns({ "one.test": "127.0.0.1", "other.test": "127.0.0.1" });
    server.route("/to-other-origin", redirect(`http://other.test:${server.port}/headers`));
    const compat = await connect({ ...LOCAL, compatTools: true, lookup: dns });
    try {
      const r = await compat.call("fetch_json", {
        url: `http://one.test:${server.port}/to-other-origin`,
        headers: { "Accept-Language": "de", Authorization: "Bearer secret", Cookie: "a=b" },
      });
      const seen = JSON.parse(r.text) as Record<string, string>;
      expect(seen["accept-language"]).toBe("de");
      expect(seen.authorization).toBeUndefined();
      expect(seen.cookie).toBeUndefined();
      const bad = await compat.call("fetch_html", {
        url: `${server.origin}/json`,
        headers: { Host: "evil.test" },
      });
      expect(bad.text).toMatch(/^Refused \[INVALID_HEADER\]/);
    } finally {
      await compat.close();
    }
  });
});
