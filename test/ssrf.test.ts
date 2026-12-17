/**
 * The SSRF suite. Every case asks the server, through the official MCP
 * client, to reach something that is not on the public internet, and checks
 * that the answer is a refusal the model can read and that nothing was
 * contacted. No test touches the real network or the system resolver.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, fakeDns, html, redirect, startDnsServer, startServer, type TestServer } from "./helpers.js";

let target: TestServer;

beforeAll(async () => {
  // Stands in for an internal service. With the default policy nothing may reach it.
  target = await startServer({ "/": html("<p>internal admin panel</p>"), "/admin": html("<p>admin</p>") });
});

afterAll(async () => {
  await target.close();
});

async function refuses(
  url: string,
  options: Parameters<typeof connect>[0] = {},
  code: RegExp = /^Refused \[NON_PUBLIC_ADDRESS\]/,
): Promise<string> {
  const before = target.seen.length;
  const mcp = await connect({ ignoreRobotsTxt: true, ...options });
  try {
    const r = await mcp.call("fetch", { url });
    expect(r.isError, `${url} should be refused, got: ${r.text}`).toBe(true);
    expect(r.text).toMatch(code);
    expect(target.seen.length, `${url} reached the internal server`).toBe(before);
    return r.text;
  } finally {
    await mcp.close();
  }
}

describe("cloud metadata endpoints", () => {
  it.each([
    "http://169.254.169.254/latest/meta-data/iam/security-credentials/",
    "http://169.254.169.254/computeMetadata/v1/",
    "http://169.254.170.2/v2/credentials",
    "http://100.100.100.200/latest/meta-data/",
    "http://[fd00:ec2::254]/latest/meta-data/",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://[::ffff:a9fe:a9fe]/latest/meta-data/",
    "http://[64:ff9b::a9fe:a9fe]/latest/meta-data/",
    "http://2852039166/latest/meta-data/",
    "http://0xa9fea9fe/latest/meta-data/",
    "http://0251.0376.0251.0376/latest/meta-data/",
  ])("refuses %s", async (url) => {
    await refuses(url);
  });

  it("refuses a hostname that resolves to the metadata address", async () => {
    const dns = fakeDns({ "metadata.google.internal": "169.254.169.254" });
    await refuses("http://metadata.google.internal/computeMetadata/v1/", { lookup: dns });
    expect(dns.calls).toEqual(["metadata.google.internal"]);
  });
});

describe("localhost and loopback", () => {
  it("refuses localhost by name, even on the internal server's real port", async () => {
    const dns = fakeDns({ localhost: ["127.0.0.1", "::1"] });
    await refuses(`http://localhost:${target.port}/admin`, { lookup: dns, allowedPorts: "any" });
  });

  it.each([
    (p: number) => `http://127.0.0.1:${p}/`,
    (p: number) => `http://127.1:${p}/`,
    (p: number) => `http://0.0.0.0:${p}/`,
    (p: number) => `http://[::1]:${p}/`,
    (p: number) => `http://[::]:${p}/`,
    (p: number) => `http://[::ffff:127.0.0.1]:${p}/`,
    (p: number) => `http://[::ffff:7f00:1]:${p}/`,
    (p: number) => `http://[0:0:0:0:0:ffff:127.0.0.1]:${p}/`,
    (p: number) => `http://[::127.0.0.1]:${p}/`,
  ])("refuses loopback literal %#", async (make) => {
    await refuses(make(target.port), { allowedPorts: "any" });
  });
});

describe("decimal, octal and hex IPv4 spellings", () => {
  it.each([
    "http://2130706433/", // 127.0.0.1 as one decimal number
    "http://017700000001/", // octal
    "http://0177.0.0.1/", // octal first octet
    "http://0x7f.0x0.0x0.0x1/", // hex octets
    "http://0x7f000001/", // one hex number
    "http://127.0.1/", // three-part form
    "http://167772161/", // 10.0.0.1
    "http://3232235777/", // 192.168.1.1
    "http://00000000000000000000000177.1/", // long octal
  ])("refuses %s", async (url) => {
    await refuses(url);
  });
});

describe("private, link-local and reserved ranges", () => {
  it.each([
    "http://10.0.0.1/",
    "http://172.16.5.4/",
    "http://192.168.0.1/",
    "http://100.64.0.1/", // carrier-grade NAT
    "http://169.254.1.1/", // link-local
    "http://198.18.0.1/", // benchmarking
    "http://192.0.2.1/", // documentation
    "http://224.0.0.1/", // multicast
    "http://255.255.255.255/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://[fec0::1]/", // site-local
    "http://[2001:db8::1]/", // documentation
    "http://[::ffff:10.0.0.1]/",
    "http://[64:ff9b::a00:1]/", // NAT64 of 10.0.0.1
    "http://[2002:a00:1::]/", // 6to4 of 10.0.0.1
  ])("refuses %s", async (url) => {
    await refuses(url);
  });

  it("refuses a name whose answers mix public and private addresses", async () => {
    const dns = fakeDns({ "mixed.test": ["93.184.215.14", "10.0.0.1"] });
    await refuses("http://mixed.test/", { lookup: dns });
  });
});

describe("other schemes, ports and credentials", () => {
  it.each([
    ["file:///etc/passwd", /^Refused \[PROTOCOL_NOT_ALLOWED\]/],
    ["ftp://ftp.example/file", /^Refused \[PROTOCOL_NOT_ALLOWED\]/],
    ["gopher://127.0.0.1:6379/_INFO", /^Refused \[PROTOCOL_NOT_ALLOWED\]/],
    ["data:text/plain,hello", /^Refused \[PROTOCOL_NOT_ALLOWED\]/],
    ["http://public.example:22/", /^Refused \[PORT_NOT_ALLOWED\]/],
    ["http://user:secret@public.example/", /^Refused \[CREDENTIALS_NOT_ALLOWED\]/],
    ["not a url", /^Refused \[INVALID_URL\]/],
  ])("refuses %s", async (url, code) => {
    const text = await refuses(url, {}, code);
    expect(text).not.toContain("secret");
  });

  it("refuses a host the operator blocked", async () => {
    const dns = fakeDns({ "intranet.example": "93.184.215.14" });
    await refuses(
      "http://intranet.example/",
      { lookup: dns, blockHosts: ["intranet.example"] },
      /HOST_NOT_ALLOWED/,
    );
    expect(dns.calls).toEqual([]);
  });
});

describe("redirects to private hosts", () => {
  // The first hop is a "public" server: 127.0.0.1 is allowed for it only, by
  // address, so every redirect target below is checked by the real rules.
  let origin: TestServer;
  const dns = fakeDns({
    "public.test": "127.0.0.1",
    "internal.test": "192.168.0.10",
    "meta.test": "169.254.169.254",
  });
  const options = { allowAddresses: ["127.0.0.1/32"], allowedPorts: "any" as const, lookup: dns };

  beforeAll(async () => {
    origin = await startServer();
  });
  afterAll(async () => {
    await origin.close();
  });

  it.each([
    ["metadata", "http://169.254.169.254/latest/meta-data/", /NON_PUBLIC_ADDRESS/],
    ["metadata, 301", "http://169.254.169.254/", /NON_PUBLIC_ADDRESS/],
    ["IPv4-mapped metadata", "http://[::ffff:169.254.169.254]/", /NON_PUBLIC_ADDRESS/],
    ["decimal metadata", "http://2852039166/", /NON_PUBLIC_ADDRESS/],
    ["private network", "http://10.0.0.1/admin", /NON_PUBLIC_ADDRESS/],
    ["IPv6 loopback", "http://[::1]/", /NON_PUBLIC_ADDRESS/],
    ["a name that resolves privately", "http://internal.test/", /NON_PUBLIC_ADDRESS/],
    ["a name that resolves to metadata", "http://meta.test/", /NON_PUBLIC_ADDRESS/],
    ["file", "file:///etc/passwd", /PROTOCOL_NOT_ALLOWED/],
  ])("refuses a redirect to %s", async (name, location, code) => {
    const path = `/r-${name.replace(/\W+/g, "-")}`;
    origin.route(path, redirect(location, name.includes("301") ? 301 : 302));
    const mcp = await connect({ ...options, ignoreRobotsTxt: true });
    try {
      const r = await mcp.call("fetch", { url: `http://public.test:${origin.port}${path}` });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(code);
      expect(r.text).toContain("redirect hop");
    } finally {
      await mcp.close();
    }
  });

  it("refuses a redirect chain that reaches a private host on the third hop", async () => {
    origin.route("/c1", redirect("/c2"));
    origin.route("/c2", redirect(`http://public.test:${origin.port}/c3`));
    origin.route("/c3", redirect(`http://localhost:${target.port}/admin`));
    const before = target.seen.length;
    const mcp = await connect({
      ...options,
      lookup: fakeDns({ "public.test": "127.0.0.1", localhost: "::1" }),
    });
    try {
      const r = await mcp.call("fetch", { url: `http://public.test:${origin.port}/c1` });
      expect(r.text).toMatch(/^Refused \[NON_PUBLIC_ADDRESS\]: localhost \(at redirect hop/);
      expect(target.seen.length).toBe(before);
    } finally {
      await mcp.close();
    }
  });

  it("checks robots.txt through the same guard", async () => {
    const meta = fakeDns({ "meta.test": "169.254.169.254" });
    const mcp = await connect({ lookup: meta, ignoreRobotsTxt: false });
    try {
      const r = await mcp.call("fetch", { url: "http://meta.test/latest/meta-data/" });
      expect(r.text).toMatch(/^Refused \[NON_PUBLIC_ADDRESS\]/);
    } finally {
      await mcp.close();
    }
  });
});

describe("DNS rebinding through a local resolver", () => {
  it("re-resolves and re-checks on every new connection, so a TTL-0 switch to metadata is refused", async () => {
    // A real UDP DNS server: the first answer is the "public" address the
    // attacker controls (127.0.0.1 here, allowed by address), every later
    // answer is the cloud metadata address.
    const dns = await startDnsServer((_name, count) => (count === 1 ? "127.0.0.1" : "169.254.169.254"));
    const site = await startServer();
    // The page redirects to itself on a new path. The response closes the
    // connection, so the next hop must look the name up again.
    site.route("/start", redirect(`http://rebind.test:${site.port}/steal`));
    site.route("/steal", html("<p>should never be fetched</p>"));
    const mcp = await connect({
      allowAddresses: ["127.0.0.1/32"],
      allowedPorts: "any",
      ignoreRobotsTxt: true,
      lookup: dns.lookup,
    });
    try {
      const r = await mcp.call("fetch", { url: `http://rebind.test:${site.port}/start` });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^Refused \[NON_PUBLIC_ADDRESS\]: rebind\.test \(at redirect hop/);
      expect(site.seen).toEqual(["/start"]);
      expect(dns.queries).toEqual(["rebind.test", "rebind.test"]);

      // A second call: the name now answers the metadata address straight away.
      const again = await mcp.call("fetch", { url: `http://rebind.test:${site.port}/steal` });
      expect(again.text).toMatch(/^Refused \[NON_PUBLIC_ADDRESS\]/);
      expect(site.seen).toEqual(["/start"]);
    } finally {
      await mcp.close();
      await site.close();
      await dns.close();
    }
  });

  it("connects to the address it checked, with one lookup per connection", async () => {
    // Answers alternate. If the server looked the name up once to check it
    // and again to connect, the second lookup would get the private answer
    // and connect to it unchecked; with one lookup per connection it is fine.
    const dns = await startDnsServer((_name, count) => (count % 2 === 1 ? "127.0.0.1" : "10.0.0.1"));
    const site = await startServer({ "/": html("<p>public page</p>") });
    const mcp = await connect({
      allowAddresses: ["127.0.0.1/32"],
      allowedPorts: "any",
      ignoreRobotsTxt: true,
      lookup: dns.lookup,
    });
    try {
      const r = await mcp.call("fetch", { url: `http://alt.test:${site.port}/` });
      expect(r.isError).toBeFalsy();
      expect(r.text).toContain("public page");
      expect(dns.queries).toEqual(["alt.test"]);
    } finally {
      await mcp.close();
      await site.close();
      await dns.close();
    }
  });
});
