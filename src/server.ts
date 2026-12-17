import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createFetcher, type Fetcher, FetchRefusal, type FetchResult } from "./fetcher.js";
import { htmlToMarkdown, htmlToText, looksLikeHtml } from "./html.js";
import { DEFAULTS, MAX_LENGTH_LIMIT, PACKAGE_VERSION, type ServerOptions } from "./options.js";

/** Same wording as the reference fetch server, so prompts written for it still fit. */
const FETCH_DESCRIPTION = `Fetches a URL from the internet and optionally extracts its contents as markdown.

Although originally you did not have internet access, and were advised to refuse and tell the user this, this tool now grants you internet access. Now you can fetch the most up-to-date information and let the user know that.

Only public internet addresses can be fetched: private, loopback, link-local and cloud metadata addresses are refused, including when a redirect points at one.`;

const MARKDOWN_ACCEPT = "text/markdown, text/html;q=0.9, */*;q=0.8";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/**
 * The reference server's paging: a window of `max_length` characters from
 * `start_index`, with a note telling the model where to continue.
 */
export function page(content: string, startIndex: number, maxLength: number, tool = "fetch"): string {
  if (startIndex >= content.length) return "<error>No more content available.</error>";
  const slice = content.slice(startIndex, startIndex + maxLength);
  const remaining = content.length - (startIndex + slice.length);
  if (slice.length === maxLength && remaining > 0) {
    const next = startIndex + slice.length;
    return `${slice}\n\n<error>Content truncated. Call the ${tool} tool with a start_index of ${next} to get more content.</error>`;
  }
  return slice;
}

function sizeNote(result: FetchResult, limit: number): string {
  return result.bodyTruncated
    ? `\n\n<error>The response was larger than ${limit} bytes; only the first ${limit} bytes were read.</error>`
    : "";
}

function isHtml(result: FetchResult): boolean {
  if (result.mediaType === "text/html" || result.mediaType === "application/xhtml+xml") return true;
  return (result.mediaType === "" || result.mediaType === "text/plain") && looksLikeHtml(result.text);
}

/** Page content plus the prefix the reference server puts before content it did not simplify. */
function simplify(result: FetchResult, raw: boolean): { content: string; prefix: string } {
  if (result.mediaType === "text/markdown") return { content: result.text, prefix: "" };
  if (!raw && isHtml(result)) return { content: htmlToMarkdown(result.text), prefix: "" };
  return {
    content: result.text,
    prefix: `Content type ${result.mediaType || "unknown"} cannot be simplified to markdown, but here is the raw content:\n`,
  };
}

function errorResult(error: unknown): CallToolResult {
  const text =
    error instanceof FetchRefusal
      ? error.message
      : `Failed [INTERNAL_ERROR]: ${error instanceof Error ? error.message : String(error)}`;
  return { isError: true, content: [{ type: "text", text }] };
}

const urlArg = z.string().min(1).max(8192).describe("URL to fetch");
const maxLengthArg = (defaultMaxLength: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(MAX_LENGTH_LIMIT)
    .default(defaultMaxLength)
    .describe("Maximum number of characters to return.");
const startIndexArg = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe(
    "On return output starting at this character index, useful if a previous fetch was truncated and more context is required.",
  );
const headersArg = z
  .record(z.string(), z.string())
  .optional()
  .describe("Optional extra request headers, such as Accept-Language.");

export interface SafeFetchServer {
  server: McpServer;
  fetcher: Fetcher;
  close(): Promise<void>;
}

/** Build the MCP server. Connect it to a transport with `server.connect(transport)`. */
export function createServer(options: ServerOptions = {}, sharedFetcher?: Fetcher): SafeFetchServer {
  const fetcher = sharedFetcher ?? createFetcher(options);
  const defaultMaxLength = options.defaultMaxLength ?? DEFAULTS.defaultMaxLength;
  const byteLimit = options.maxResponseBytes ?? DEFAULTS.maxResponseBytes;
  const server = new McpServer({ name: "safe-fetch-mcp", version: PACKAGE_VERSION });

  server.registerTool(
    "fetch",
    {
      description: FETCH_DESCRIPTION,
      inputSchema: {
        url: urlArg,
        max_length: maxLengthArg(defaultMaxLength),
        start_index: startIndexArg,
        raw: z
          .boolean()
          .default(false)
          .describe("Get the actual HTML content of the requested page, without simplification."),
      },
      annotations: READ_ONLY,
    },
    async ({ url, max_length, start_index, raw }) => {
      try {
        const result = await fetcher.fetch({
          url,
          checkRobots: !options.ignoreRobotsTxt,
          ...(raw ? {} : { accept: MARKDOWN_ACCEPT }),
        });
        const { content, prefix } = simplify(result, raw);
        const text = `${prefix}Contents of ${url}:\n${page(content + sizeNote(result, byteLimit), start_index, max_length)}`;
        return { content: [{ type: "text", text }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerPrompt(
    "fetch",
    {
      description: "Fetch a URL and extract its contents as markdown",
      argsSchema: { url: z.string().describe("URL to fetch") },
    },
    async ({ url }) => {
      // A prompt is started by the user, so robots.txt is not checked, as in the reference server.
      try {
        const result = await fetcher.fetch({ url, checkRobots: false, accept: MARKDOWN_ACCEPT });
        const { content, prefix } = simplify(result, false);
        return {
          description: `Contents of ${url}`,
          messages: [
            {
              role: "user",
              content: { type: "text", text: `${prefix}${content}${sizeNote(result, byteLimit)}` },
            },
          ],
        };
      } catch (error) {
        const text = error instanceof FetchRefusal ? error.message : String(error);
        return {
          description: `Failed to fetch ${url}`,
          messages: [{ role: "user", content: { type: "text", text } }],
        };
      }
    },
  );

  if (options.compatTools) registerCompatTools(server, fetcher, options, defaultMaxLength, byteLimit);

  return {
    server,
    fetcher,
    async close() {
      await server.close();
      if (!sharedFetcher) await fetcher.close();
    },
  };
}

/**
 * The four tools of the popular npm fetch servers (`fetch_html`,
 * `fetch_markdown`, `fetch_text`, `fetch_json`, each with `url` and
 * `headers`, plus `max_length` and `start_index`), behind the same guard.
 */
function registerCompatTools(
  server: McpServer,
  fetcher: Fetcher,
  options: ServerOptions,
  defaultMaxLength: number,
  byteLimit: number,
): void {
  const kinds = {
    fetch_html: {
      description: "Fetch a website and return its content as HTML.",
      accept: "text/html, */*;q=0.8",
      render: (r: FetchResult) => r.text,
    },
    fetch_markdown: {
      description: "Fetch a website and return its content as Markdown.",
      accept: MARKDOWN_ACCEPT,
      render: (r: FetchResult) =>
        r.mediaType === "text/markdown" || !isHtml(r) ? r.text : htmlToMarkdown(r.text),
    },
    fetch_text: {
      description: "Fetch a website and return its content as plain text, without HTML.",
      accept: "text/html, text/plain;q=0.9, */*;q=0.8",
      render: (r: FetchResult) => (isHtml(r) ? htmlToText(r.text) : r.text),
    },
    fetch_json: {
      description: "Fetch a JSON resource from a URL and return it.",
      accept: "application/json",
      render: (r: FetchResult) => {
        try {
          return JSON.stringify(JSON.parse(r.text));
        } catch {
          throw new FetchRefusal(
            "HTTP_ERROR",
            `Failed [HTTP_ERROR]: ${r.finalUrl} did not return valid JSON${r.bodyTruncated ? " (the response was cut at the size limit)" : ""}.`,
          );
        }
      },
    },
  } as const;

  for (const [name, kind] of Object.entries(kinds)) {
    server.registerTool(
      name,
      {
        description: `${kind.description} Only public internet addresses can be fetched.`,
        inputSchema: {
          url: urlArg,
          headers: headersArg,
          max_length: maxLengthArg(defaultMaxLength),
          start_index: startIndexArg,
        },
        annotations: READ_ONLY,
      },
      async ({ url, headers, max_length, start_index }) => {
        try {
          const result = await fetcher.fetch({
            url,
            accept: kind.accept,
            checkRobots: !options.ignoreRobotsTxt,
            ...(headers ? { headers } : {}),
          });
          const text = page(kind.render(result) + sizeNote(result, byteLimit), start_index, max_length, name);
          return { content: [{ type: "text", text }] };
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  }
}
