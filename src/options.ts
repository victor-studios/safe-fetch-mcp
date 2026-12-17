import type { LookupFunction } from "node:net";

/** Everything the operator can configure. The model never sees or changes any of it. */
export interface ServerOptions {
  /** Default `max_length` when the model does not pass one. Default 5000, as in the reference fetch server. */
  defaultMaxLength?: number;
  /** Largest response body read, in bytes. A longer body is cut at this size. Default 5 MiB. */
  maxResponseBytes?: number;
  /** Time allowed for each hop to return response headers, in milliseconds. Default 10 000. */
  hopTimeoutMs?: number;
  /** Time allowed for a whole fetch, redirects and body included, in milliseconds. Default 30 000. */
  totalTimeoutMs?: number;
  /** Redirects followed. Default 5. */
  maxRedirects?: number;
  /** User-Agent sent on every request. */
  userAgent?: string;
  /** Skip the robots.txt check for fetches the model starts. Default false. */
  ignoreRobotsTxt?: boolean;
  /** Also register `fetch_html`, `fetch_markdown`, `fetch_text` and `fetch_json`. Default false. */
  compatTools?: boolean;
  /**
   * When set, only these hosts (and their subdomains) may be fetched. The
   * private-address guard still applies to them.
   */
  allowedHosts?: readonly string[];
  /** Hosts (and their subdomains) that are always refused. */
  blockHosts?: readonly string[];
  /** Allowed ports, or "any". Default `[80, 443]`. */
  allowedPorts?: readonly number[] | "any";
  /** Addresses or CIDR ranges to treat as public, e.g. one internal service you trust. Default none. */
  allowAddresses?: readonly string[];
  /** Extra addresses or CIDR ranges to refuse. */
  blockAddresses?: readonly string[];
  /** Replacement for `dns.lookup`. Its answers are still checked. Mainly for tests. */
  lookup?: LookupFunction;
}

export const DEFAULTS = {
  defaultMaxLength: 5000,
  maxResponseBytes: 5 * 1024 * 1024,
  hopTimeoutMs: 10_000,
  totalTimeoutMs: 30_000,
  maxRedirects: 5,
} as const;

export const MAX_LENGTH_LIMIT = 999_999;

export const PACKAGE_VERSION = "0.1.0";

export const DEFAULT_USER_AGENT = `safe-fetch-mcp/${PACKAGE_VERSION} (+https://github.com/victor-studios/safe-fetch-mcp)`;

/** The robots.txt product tokens this server obeys, besides `*`. */
export const ROBOTS_TOKENS = ["safe-fetch-mcp", "modelcontextprotocol"] as const;
