import { parseArgs } from "node:util";
import type { ServerOptions } from "./options.js";

function list(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function int(name: string, value: string | undefined, min: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`--${name} must be an integer >= ${min}`);
  return n;
}

export function parseCli(argv: string[]): {
  help: boolean;
  version: boolean;
  http: boolean;
  host?: string;
  port?: number;
  options: ServerOptions;
} {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      http: { type: "boolean" },
      host: { type: "string" },
      port: { type: "string" },
      "compat-tools": { type: "boolean" },
      "ignore-robots-txt": { type: "boolean" },
      "user-agent": { type: "string" },
      "max-length": { type: "string" },
      "max-response-bytes": { type: "string" },
      "timeout-ms": { type: "string" },
      "total-timeout-ms": { type: "string" },
      "max-redirects": { type: "string" },
      "allowed-hosts": { type: "string" },
      "block-hosts": { type: "string" },
      "allowed-ports": { type: "string" },
      "allow-addresses": { type: "string" },
      "block-addresses": { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });

  const options: ServerOptions = {};
  const set = <K extends keyof ServerOptions>(key: K, value: ServerOptions[K] | undefined) => {
    if (value !== undefined) options[key] = value;
  };
  set("compatTools", values["compat-tools"]);
  set("ignoreRobotsTxt", values["ignore-robots-txt"]);
  set("userAgent", values["user-agent"]);
  set("defaultMaxLength", int("max-length", values["max-length"], 1));
  set("maxResponseBytes", int("max-response-bytes", values["max-response-bytes"], 1));
  set("hopTimeoutMs", int("timeout-ms", values["timeout-ms"], 1));
  set("totalTimeoutMs", int("total-timeout-ms", values["total-timeout-ms"], 1));
  set("maxRedirects", int("max-redirects", values["max-redirects"], 0));
  set("allowedHosts", list(values["allowed-hosts"]));
  set("blockHosts", list(values["block-hosts"]));
  set("allowAddresses", list(values["allow-addresses"]));
  set("blockAddresses", list(values["block-addresses"]));
  const ports = values["allowed-ports"];
  if (ports !== undefined) {
    options.allowedPorts =
      ports.trim() === "any"
        ? "any"
        : (list(ports) ?? []).map((p) => {
            const n = int("allowed-ports", p, 1);
            if (n === undefined || n > 65535)
              throw new Error("--allowed-ports must list ports from 1 to 65535");
            return n;
          });
  }

  const port = int("port", values.port, 0);
  return {
    help: values.help ?? false,
    version: values.version ?? false,
    http: values.http ?? false,
    ...(values.host !== undefined ? { host: values.host } : {}),
    ...(port !== undefined ? { port } : {}),
    options,
  };
}
