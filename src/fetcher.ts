import { createSafeFetch, type SafeFetch, SsrfError } from "@victor-studios/safe-redirect-check/fetch";
import { DEFAULT_USER_AGENT, DEFAULTS, ROBOTS_TOKENS, type ServerOptions } from "./options.js";
import { isAllowedByRobots, ROBOTS_MAX_BYTES } from "./robots.js";

/** Why a fetch did not return content. Every code has a message written for the model. */
export type RefusalCode =
  | "NON_PUBLIC_ADDRESS"
  | "PROTOCOL_NOT_ALLOWED"
  | "PORT_NOT_ALLOWED"
  | "CREDENTIALS_NOT_ALLOWED"
  | "HOST_NOT_ALLOWED"
  | "INVALID_URL"
  | "INVALID_HEADER"
  | "TOO_MANY_REDIRECTS"
  | "REDIRECT_LOOP"
  | "INVALID_REDIRECT"
  | "ROBOTS_DISALLOWED"
  | "TIMEOUT"
  | "DNS_ERROR"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
  | "BINARY_CONTENT";

/**
 * A fetch that did not return content. `message` is meant to be shown to the
 * model as is: it says what happened and whether trying again can help.
 */
export class FetchRefusal extends Error {
  override readonly name = "FetchRefusal";
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message);
  }
}

export interface FetchRequest {
  url: string;
  /** Extra request headers from the model. Checked by {@link checkHeaders}. */
  headers?: Record<string, string>;
  /** Accept header to send. */
  accept?: string;
  /** Check robots.txt first. True for fetches the model starts on its own. */
  checkRobots: boolean;
}

export interface FetchResult {
  /** The URL that was asked for. */
  url: string;
  /** Where the redirects ended. */
  finalUrl: string;
  status: number;
  /** The media type, lower case, without parameters. Empty if the server sent none. */
  mediaType: string;
  /** The body decoded as text. */
  text: string;
  /** True when the body was longer than `maxResponseBytes` and was cut. */
  bodyTruncated: boolean;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CROSS_ORIGIN_SECRETS = ["authorization", "cookie", "proxy-authorization"];

/** Headers the model may not set: they would change how the request is framed or routed. */
const FORBIDDEN_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "keep-alive",
  "expect",
  "accept-encoding",
]);

const BINARY_TYPES = [
  /^image\//,
  /^audio\//,
  /^video\//,
  /^font\//,
  /^application\/(octet-stream|pdf|zip|gzip|x-gzip|x-tar|x-7z-compressed|x-rar-compressed|wasm|x-msdownload)$/,
  /^application\/vnd\.(?!.*\+(json|xml)$)/,
];

/** Check headers the model supplied. Throws {@link FetchRefusal} with code `INVALID_HEADER`. */
export function checkHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
      throw new FetchRefusal(
        "INVALID_HEADER",
        `Refused [INVALID_HEADER]: "${name}" is not a valid header name.`,
      );
    }
    if (/[\r\n\0]/.test(value)) {
      throw new FetchRefusal(
        "INVALID_HEADER",
        `Refused [INVALID_HEADER]: the value of "${name}" contains a line break or NUL character.`,
      );
    }
    if (FORBIDDEN_HEADERS.has(lower) || lower.startsWith("proxy-") || lower.startsWith("sec-")) {
      throw new FetchRefusal(
        "INVALID_HEADER",
        `Refused [INVALID_HEADER]: the "${name}" header cannot be set through this tool. Call it again without that header.`,
      );
    }
    out[lower] = value;
  }
  return out;
}

function hostMatches(host: string, list: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return list.some((entry) => {
    const e = entry
      .toLowerCase()
      .replace(/^\*?\./, "")
      .replace(/\.$/, "");
    return h === e || h.endsWith(`.${e}`);
  });
}

/** Strip credentials, query and fragment so a refusal message never repeats secrets. */
function show(url: URL | string | null | undefined): string {
  if (!url) return "the URL";
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    return u.href;
  } catch {
    return String(url);
  }
}

function refusalFromSsrf(
  error: SsrfError,
  requested: string,
  ports: readonly number[] | "any",
): FetchRefusal {
  const where = error.url && error.url !== requested ? ` (at redirect hop ${error.url})` : "";
  const target = error.url ?? requested;
  let host = "";
  try {
    host = new URL(target).hostname;
  } catch {}
  const noRetry = "Retrying will not help.";
  switch (error.code) {
    case "NON_PUBLIC_ADDRESS":
      return new FetchRefusal(
        "NON_PUBLIC_ADDRESS",
        `Refused [NON_PUBLIC_ADDRESS]: ${host || target}${where} is not on the public internet. It is or resolves to a private, loopback, link-local, cloud metadata or reserved address, and this server only fetches public addresses. ${noRetry} Tell the user the URL points at a private or internal address.`,
      );
    case "PROTOCOL_NOT_ALLOWED":
      return new FetchRefusal(
        "PROTOCOL_NOT_ALLOWED",
        `Refused [PROTOCOL_NOT_ALLOWED]: ${show(target)}${where} does not use http or https. Only http:// and https:// URLs can be fetched.`,
      );
    case "PORT_NOT_ALLOWED":
      return new FetchRefusal(
        "PORT_NOT_ALLOWED",
        `Refused [PORT_NOT_ALLOWED]: ${show(target)}${where} uses a port this server does not allow. Allowed ports: ${ports === "any" ? "any" : ports.join(", ")}. ${noRetry}`,
      );
    case "CREDENTIALS_NOT_ALLOWED":
      return new FetchRefusal(
        "CREDENTIALS_NOT_ALLOWED",
        `Refused [CREDENTIALS_NOT_ALLOWED]: URLs with a user name or password in them (user:pass@host) cannot be fetched${where}.`,
      );
    case "HOST_NOT_ALLOWED":
      return new FetchRefusal(
        "HOST_NOT_ALLOWED",
        `Refused [HOST_NOT_ALLOWED]: ${host || target}${where} is blocked by this server's configuration. ${noRetry}`,
      );
    case "INVALID_URL":
      return new FetchRefusal(
        "INVALID_URL",
        "Refused [INVALID_URL]: the url argument is not a valid absolute URL. Pass a full URL such as https://example.com/page.",
      );
    case "TOO_MANY_REDIRECTS":
      return new FetchRefusal(
        "TOO_MANY_REDIRECTS",
        `Failed [TOO_MANY_REDIRECTS]: ${show(requested)} redirected too many times.`,
      );
    case "REDIRECT_LOOP":
      return new FetchRefusal(
        "REDIRECT_LOOP",
        `Failed [REDIRECT_LOOP]: ${show(requested)} redirects in a loop.`,
      );
    default:
      return new FetchRefusal(
        "INVALID_REDIRECT",
        `Failed [INVALID_REDIRECT]: ${show(requested)} sent a redirect that could not be followed${where}.`,
      );
  }
}

function errorCodeOf(error: unknown): string | undefined {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
  const code = e?.cause?.code ?? e?.code;
  return typeof code === "string" ? code : undefined;
}

function isTimeout(error: unknown): boolean {
  const e = error as { name?: string; cause?: { name?: string } } | null | undefined;
  const names = [e?.name, e?.cause?.name];
  return names.includes("TimeoutError") || errorCodeOf(error) === "UND_ERR_HEADERS_TIMEOUT";
}

function charsetOf(contentType: string, head: Uint8Array): string {
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)"?/i.exec(contentType)?.[1];
  if (fromHeader) return fromHeader;
  const ascii = new TextDecoder("latin1").decode(head.subarray(0, 1024));
  return /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(ascii)?.[1] ?? "utf-8";
}

function decode(bytes: Uint8Array, contentType: string): string {
  const charset = charsetOf(contentType, bytes);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!body) return { bytes: new Uint8Array(), truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        chunks.push(value.subarray(0, limit - size));
        size = limit;
        truncated = true;
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    if (truncated) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

export interface Fetcher {
  fetch(request: FetchRequest): Promise<FetchResult>;
  close(): Promise<void>;
}

/** The one place this server touches the network. Every hop goes through the guarded fetch. */
export function createFetcher(options: ServerOptions = {}): Fetcher {
  const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULTS.maxResponseBytes;
  const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULTS.totalTimeoutMs;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const allowedPorts = options.allowedPorts ?? [80, 443];
  const allowedHosts = options.allowedHosts;

  const safe: SafeFetch = createSafeFetch({
    maxRedirects,
    timeoutMs: options.hopTimeoutMs ?? DEFAULTS.hopTimeoutMs,
    allowedPorts,
    ...(options.allowAddresses ? { allowAddresses: options.allowAddresses } : {}),
    ...(options.blockAddresses ? { blockAddresses: options.blockAddresses } : {}),
    ...(options.blockHosts ? { blockHosts: options.blockHosts } : {}),
    ...(options.lookup ? { lookup: options.lookup } : {}),
  });

  function checkAllowedHost(url: URL, requested: string): void {
    if (allowedHosts && allowedHosts.length > 0 && !hostMatches(url.hostname, allowedHosts)) {
      const where = url.href !== requested ? ` (at redirect hop ${show(url)})` : "";
      throw new FetchRefusal(
        "HOST_NOT_ALLOWED",
        `Refused [HOST_NOT_ALLOWED]: ${url.hostname}${where} is not on this server's list of allowed hosts. Retrying will not help.`,
      );
    }
  }

  /** GET with redirects followed by hand, so every hop is checked by the policy, the DNS guard and the host list. */
  async function get(
    requested: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<{ response: Response; url: URL }> {
    let url: URL;
    try {
      url = safe.validateUrl(requested);
    } catch (error) {
      if (error instanceof SsrfError) throw refusalFromSsrf(error, requested, allowedPorts);
      throw error;
    }
    let current = { ...headers };
    const visited = new Set<string>([url.href]);
    for (let redirects = 0; ; redirects++) {
      checkAllowedHost(url, requested);
      const response = (await safe.fetchHop(url, {
        method: "GET",
        headers: current,
        signal,
      })) as unknown as Response;
      const location = response.headers.get("location");
      if (!REDIRECT_STATUSES.has(response.status) || location === null) return { response, url };
      void response.body?.cancel().catch(() => {});
      if (redirects >= maxRedirects) {
        throw new FetchRefusal(
          "TOO_MANY_REDIRECTS",
          `Failed [TOO_MANY_REDIRECTS]: ${show(requested)} redirected more than ${maxRedirects} times.`,
        );
      }
      let next: URL;
      try {
        next = safe.validateUrl(location, url);
      } catch (error) {
        if (error instanceof SsrfError && error.code === "INVALID_URL") {
          throw new FetchRefusal(
            "INVALID_REDIRECT",
            `Failed [INVALID_REDIRECT]: ${show(url)} redirected to a Location that is not a valid URL.`,
          );
        }
        if (error instanceof SsrfError) {
          throw refusalFromSsrf(
            new SsrfError(error.code, error.message, error.url ?? show(new URL(location, url))),
            requested,
            allowedPorts,
          );
        }
        throw error;
      }
      if (visited.has(next.href)) {
        throw new FetchRefusal(
          "REDIRECT_LOOP",
          `Failed [REDIRECT_LOOP]: ${show(requested)} redirects in a loop.`,
        );
      }
      visited.add(next.href);
      if (next.origin !== url.origin) {
        current = Object.fromEntries(
          Object.entries(current).filter(([name]) => !CROSS_ORIGIN_SECRETS.includes(name)),
        );
      }
      url = next;
    }
  }

  async function guarded<T>(requested: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = AbortSignal.timeout(totalTimeoutMs);
    try {
      return await run(signal);
    } catch (error) {
      if (error instanceof FetchRefusal) throw error;
      if (error instanceof SsrfError) throw refusalFromSsrf(error, requested, allowedPorts);
      if (isTimeout(error) || signal.aborted) {
        throw new FetchRefusal(
          "TIMEOUT",
          `Failed [TIMEOUT]: ${show(requested)} did not answer in time. The site may be slow or down; you can try again later.`,
        );
      }
      const code = errorCodeOf(error);
      if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") {
        let host = requested;
        try {
          host = new URL(requested).hostname;
        } catch {}
        throw new FetchRefusal(
          "DNS_ERROR",
          `Failed [DNS_ERROR]: the host name ${host} could not be resolved.`,
        );
      }
      throw new FetchRefusal(
        "NETWORK_ERROR",
        `Failed [NETWORK_ERROR]: could not fetch ${show(requested)}${code ? ` (${code})` : ""}.`,
      );
    }
  }

  async function robotsAllows(target: URL, signal: AbortSignal): Promise<void> {
    const robotsUrl = new URL("/robots.txt", target.origin).href;
    let result: { response: Response; url: URL };
    try {
      result = await get(robotsUrl, { "user-agent": userAgent, accept: "text/plain" }, signal);
    } catch (error) {
      if (error instanceof SsrfError) throw refusalFromSsrf(error, robotsUrl, allowedPorts);
      if (error instanceof FetchRefusal && error.code !== "NETWORK_ERROR" && error.code !== "TIMEOUT") {
        throw error;
      }
      throw new FetchRefusal(
        "ROBOTS_DISALLOWED",
        `Refused [ROBOTS_DISALLOWED]: could not read ${robotsUrl}, so fetching this site on your own is not allowed. The user can ask for the page with the fetch prompt instead.`,
      );
    }
    const { response } = result;
    if (response.status === 401 || response.status === 403 || response.status >= 500) {
      void response.body?.cancel().catch(() => {});
      throw new FetchRefusal(
        "ROBOTS_DISALLOWED",
        `Refused [ROBOTS_DISALLOWED]: ${robotsUrl} answered ${response.status}, so fetching this site on your own is not allowed. The user can ask for the page with the fetch prompt instead.`,
      );
    }
    if (response.status >= 400) {
      void response.body?.cancel().catch(() => {});
      return; // No robots.txt: everything is allowed.
    }
    const { bytes } = await readCapped(response.body as ReadableStream<Uint8Array> | null, ROBOTS_MAX_BYTES);
    const text = new TextDecoder("utf-8").decode(bytes);
    if (!isAllowedByRobots(text, target, ROBOTS_TOKENS)) {
      throw new FetchRefusal(
        "ROBOTS_DISALLOWED",
        `Refused [ROBOTS_DISALLOWED]: the site's robots.txt (${robotsUrl}) does not allow automated fetching of ${show(target)}. Do not retry. The user can ask for the page with the fetch prompt instead.`,
      );
    }
  }

  async function fetch(request: FetchRequest): Promise<FetchResult> {
    const headers = checkHeaders(request.headers);
    headers["user-agent"] ??= userAgent;
    if (request.accept) headers.accept ??= request.accept;
    return guarded(request.url, async (signal) => {
      if (request.checkRobots) {
        let target: URL;
        try {
          target = safe.validateUrl(request.url);
        } catch (error) {
          if (error instanceof SsrfError) throw refusalFromSsrf(error, request.url, allowedPorts);
          throw error;
        }
        await robotsAllows(target, signal);
      }
      const { response, url } = await get(request.url, headers, signal);
      if (response.status >= 400) {
        void response.body?.cancel().catch(() => {});
        throw new FetchRefusal(
          "HTTP_ERROR",
          `Failed [HTTP_ERROR]: ${show(url)} answered with status ${response.status}${response.statusText ? ` ${response.statusText}` : ""}.`,
        );
      }
      const contentType = response.headers.get("content-type") ?? "";
      const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      if (BINARY_TYPES.some((re) => re.test(mediaType))) {
        void response.body?.cancel().catch(() => {});
        throw new FetchRefusal(
          "BINARY_CONTENT",
          `Failed [BINARY_CONTENT]: ${show(url)} is ${mediaType}, which is not text. This tool only returns text, HTML, Markdown, JSON and XML.`,
        );
      }
      const { bytes, truncated } = await readCapped(
        response.body as ReadableStream<Uint8Array> | null,
        maxResponseBytes,
      );
      return {
        url: request.url,
        finalUrl: url.href,
        status: response.status,
        mediaType,
        text: decode(bytes, contentType),
        bodyTruncated: truncated,
      };
    });
  }

  return { fetch, close: () => safe.close() };
}
