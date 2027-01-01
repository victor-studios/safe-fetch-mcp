import { describe, expect, it } from "vitest";
import { parseCli } from "../src/args.js";
import { checkHeaders, FetchRefusal } from "../src/fetcher.js";
import { htmlToMarkdown, htmlToText, looksLikeHtml } from "../src/html.js";
import { isAllowedByRobots } from "../src/robots.js";
import { page } from "../src/server.js";

describe("page", () => {
  it("returns short content whole, with no note", () => {
    expect(page("hello", 0, 10)).toBe("hello");
  });

  it("cuts long content and says where to continue, in the reference server's words", () => {
    expect(page("abcdefghij", 0, 4)).toBe(
      "abcd\n\n<error>Content truncated. Call the fetch tool with a start_index of 4 to get more content.</error>",
    );
    expect(page("abcdefghij", 4, 4)).toContain("start_index of 8");
  });

  it("has no note when the window ends exactly at the end", () => {
    expect(page("abcdefgh", 4, 4)).toBe("efgh");
    expect(page("abcdefghij", 8, 4)).toBe("ij");
  });

  it("says there is nothing more past the end", () => {
    expect(page("abc", 3, 10)).toBe("<error>No more content available.</error>");
    expect(page("", 0, 10)).toBe("<error>No more content available.</error>");
  });

  it("names the tool to call again", () => {
    expect(page("abcdef", 0, 2, "fetch_markdown")).toContain("Call the fetch_markdown tool");
  });
});

describe("robots.txt", () => {
  const url = (path: string) => new URL(`https://site.example${path}`);
  const tokens = ["safe-fetch-mcp", "modelcontextprotocol"];

  it("allows everything when there are no rules", () => {
    expect(isAllowedByRobots("", url("/a"), tokens)).toBe(true);
    expect(isAllowedByRobots("User-agent: *\nDisallow:", url("/a"), tokens)).toBe(true);
  });

  it("applies the * group", () => {
    const txt = "User-agent: *\nDisallow: /private\n";
    expect(isAllowedByRobots(txt, url("/private/x"), tokens)).toBe(false);
    expect(isAllowedByRobots(txt, url("/public"), tokens)).toBe(true);
  });

  it("prefers a group naming our token over *", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: safe-fetch-mcp\nAllow: /\n";
    expect(isAllowedByRobots(txt, url("/a"), tokens)).toBe(true);
  });

  it("obeys rules for the reference server's ModelContextProtocol token", () => {
    const txt = "User-agent: ModelContextProtocol\nDisallow: /\n";
    expect(isAllowedByRobots(txt, url("/a"), tokens)).toBe(false);
  });

  it("uses the longest match, and allow wins a tie", () => {
    const txt = "User-agent: *\nDisallow: /docs\nAllow: /docs/public\nDisallow: /x\nAllow: /x\n";
    expect(isAllowedByRobots(txt, url("/docs/secret"), tokens)).toBe(false);
    expect(isAllowedByRobots(txt, url("/docs/public/a"), tokens)).toBe(true);
    expect(isAllowedByRobots(txt, url("/x"), tokens)).toBe(true);
  });

  it("supports * and $", () => {
    const txt = "User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp*/cache\n";
    expect(isAllowedByRobots(txt, url("/a/b.pdf"), tokens)).toBe(false);
    expect(isAllowedByRobots(txt, url("/a/b.pdf?x=1"), tokens)).toBe(true);
    expect(isAllowedByRobots(txt, url("/tmp123/cache/a"), tokens)).toBe(false);
  });

  it("joins consecutive user-agent lines into one group and ignores comments", () => {
    const txt = "User-agent: other\nUser-agent: safe-fetch-mcp # us\nDisallow: /no\n";
    expect(isAllowedByRobots(txt, url("/no"), tokens)).toBe(false);
  });

  it("compares percent-escapes of unreserved characters as equal", () => {
    expect(isAllowedByRobots("User-agent: *\nDisallow: /~joe", url("/%7Ejoe/x"), tokens)).toBe(false);
  });

  it.each([
    ["/café/", "/café/menu"],
    ["/caf%c3%a9/", "/café/menu"],
    ["/my folder/", "/my folder/a"],
    ["/a?q='x'", "/a?q='x'"],
    ["/a$b", "/a$b/c"],
    ["/a%2Ab", "/a*b"],
    ["/a*b$", "/a*b"],
  ])("matches the rule %s to the path %s in either spelling", (rule, path) => {
    expect(isAllowedByRobots(`User-agent: *\nDisallow: ${rule}`, url(path), tokens)).toBe(false);
  });

  it("does not read %2A in a rule as a wildcard", () => {
    expect(isAllowedByRobots("User-agent: *\nDisallow: /a%2Ab", url("/axb"), tokens)).toBe(true);
  });

  it.each(["Crawl-delay: 5", "Sitemap: https://site.example/sitemap.xml"])(
    "keeps a list of user-agent lines together around %s",
    (line) => {
      const txt = `User-agent: safe-fetch-mcp\n${line}\nUser-agent: other\nDisallow: /\n`;
      expect(isAllowedByRobots(txt, url("/a"), tokens)).toBe(false);
    },
  );

  it("does not let an anchored rule use the same text twice", () => {
    const txt = "User-agent: *\nDisallow: /ab*ba$\n";
    expect(isAllowedByRobots(txt, url("/aba"), tokens)).toBe(true);
    expect(isAllowedByRobots(txt, url("/abba"), tokens)).toBe(false);
  });

  it("answers at once for a rule with many wildcards", () => {
    const txt = `User-agent: *\nDisallow: /${"*a".repeat(30)}*b\n`;
    const start = performance.now();
    expect(isAllowedByRobots(txt, url(`/${"a".repeat(2000)}`), tokens)).toBe(true);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("HTML conversion", () => {
  const article = `<!doctype html><html><head><title>Field notes</title><script>alert(1)</script></head>
    <body><nav>Home | About</nav><article><h1>Field notes</h1>
    <p>${"The first paragraph has enough words to count as an article body for Readability. ".repeat(6)}</p>
    <p>See <a href="https://example.com/more">more</a>.</p><ul><li>one</li><li>two</li></ul></article>
    <footer>Copyright</footer></body></html>`;

  it("turns an article into Markdown with the title on top and no script", () => {
    const md = htmlToMarkdown(article);
    expect(md.startsWith("# Field notes")).toBe(true);
    expect(md).toContain("[more](https://example.com/more)");
    expect(md).toMatch(/\* one|- one/);
    expect(md).not.toContain("alert(1)");
  });

  it("falls back to the whole body for a short page", () => {
    const md = htmlToMarkdown(
      "<html><head><title>T</title></head><body><p>Short <b>page</b></p></body></html>",
    );
    expect(md).toContain("# T");
    expect(md).toContain("Short **page**");
  });

  it("extracts visible text", () => {
    expect(htmlToText("<body><style>x{}</style><p>a</p>\n\n<p>b  c</p></body>")).toBe("a\nb c");
  });

  it("recognises HTML without a content type", () => {
    expect(looksLikeHtml("﻿  <!DOCTYPE html><html>")).toBe(true);
    expect(looksLikeHtml('{"a":1}')).toBe(false);
  });
});

describe("checkHeaders", () => {
  it("passes ordinary headers through, lower-cased", () => {
    expect(checkHeaders({ "Accept-Language": "de" })).toEqual({ "accept-language": "de" });
    expect(checkHeaders(undefined)).toEqual({});
  });

  it.each([
    "Host",
    "Connection",
    "Transfer-Encoding",
    "Proxy-Authorization",
    "Content-Length",
    "Sec-Fetch-Site",
  ])("refuses %s", (name) => {
    expect(() => checkHeaders({ [name]: "x" })).toThrow(FetchRefusal);
  });

  it("refuses header injection and bad names", () => {
    expect(() => checkHeaders({ "X-A": "1\r\nHost: evil" })).toThrow(/line break/);
    expect(() => checkHeaders({ "X A": "1" })).toThrow(/not a valid header name/);
  });
});

describe("parseCli", () => {
  it("has quiet defaults", () => {
    expect(parseCli([])).toEqual({ help: false, version: false, http: false, options: {} });
  });

  it("parses every option", () => {
    const cli = parseCli([
      "--http",
      "--host",
      "0.0.0.0",
      "--port",
      "8080",
      "--compat-tools",
      "--ignore-robots-txt",
      "--max-length",
      "20000",
      "--max-response-bytes",
      "1000",
      "--timeout-ms",
      "500",
      "--total-timeout-ms",
      "900",
      "--max-redirects",
      "0",
      "--allowed-hosts",
      "docs.example, api.example",
      "--allowed-ports",
      "443,8443",
      "--allow-addresses",
      "10.0.0.5/32",
    ]);
    expect(cli).toMatchObject({ http: true, host: "0.0.0.0", port: 8080 });
    expect(cli.options).toEqual({
      compatTools: true,
      ignoreRobotsTxt: true,
      defaultMaxLength: 20000,
      maxResponseBytes: 1000,
      hopTimeoutMs: 500,
      totalTimeoutMs: 900,
      maxRedirects: 0,
      allowedHosts: ["docs.example", "api.example"],
      allowedPorts: [443, 8443],
      allowAddresses: ["10.0.0.5/32"],
    });
    expect(parseCli(["--allowed-ports", "any"]).options.allowedPorts).toBe("any");
  });

  it("rejects bad values and unknown flags", () => {
    expect(() => parseCli(["--max-length", "0"])).toThrow();
    expect(() => parseCli(["--allowed-ports", "70000"])).toThrow();
    expect(() => parseCli(["--allow-private-ips"])).toThrow();
  });
});

describe("version", () => {
  it("matches package.json", async () => {
    const { readFileSync } = await import("node:fs");
    const { PACKAGE_VERSION } = await import("../src/options.js");
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    expect(PACKAGE_VERSION).toBe(pkg.version);
  });
});
