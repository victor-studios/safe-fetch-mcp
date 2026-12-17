/**
 * A small robots.txt evaluator following RFC 9309: the most specific group
 * for our product tokens (or `*`), longest matching rule wins, `allow` wins a
 * tie, `*` and `$` wildcards.
 */

interface Rule {
  allow: boolean;
  pattern: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
}

/** RFC 9309 asks parsers to read at least 500 KiB. More than that is ignored. */
export const ROBOTS_MAX_BYTES = 512 * 1024;

export function parseRobots(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | undefined;
  let lastWasAgent = false;
  for (const rawLine of text.replace(/^﻿/, "").split(/\r\n|\r|\n/)) {
    const line = rawLine.split("#", 1)[0]?.trim() ?? "";
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!lastWasAgent || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === "allow" || key === "disallow") {
      lastWasAgent = false;
      if (!current) continue;
      // An empty disallow means "allow everything" and adds no rule.
      if (value === "") continue;
      current.rules.push({ allow: key === "allow", pattern: value });
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function rulesFor(groups: Group[], tokens: readonly string[]): Rule[] {
  const wanted = tokens.map((t) => t.toLowerCase());
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && wanted.includes(a)));
  if (specific.length > 0) return specific.flatMap((g) => g.rules);
  return groups.filter((g) => g.agents.includes("*")).flatMap((g) => g.rules);
}

/** Decode percent-escapes of unreserved characters so `/%7Efoo` and `/~foo` compare equal. */
function normalise(path: string): string {
  return path.replace(/%([0-9a-fA-F]{2})/g, (match, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return /[A-Za-z0-9\-._~]/.test(char) ? char : match.toUpperCase();
  });
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = normalise(anchored ? pattern.slice(0, -1) : pattern);
  const regex = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${regex}${anchored ? "$" : ""}`).test(path);
}

/** Whether `url` may be fetched by a crawler with one of `tokens`, per this robots.txt. */
export function isAllowedByRobots(robotsTxt: string, url: URL, tokens: readonly string[]): boolean {
  const path = normalise((url.pathname || "/") + url.search);
  if (path === "/robots.txt") return true;
  let best: Rule | undefined;
  let bestLength = -1;
  for (const rule of rulesFor(parseRobots(robotsTxt), tokens)) {
    if (!matches(rule.pattern, path)) continue;
    const length = rule.pattern.length;
    if (length > bestLength || (length === bestLength && rule.allow && !best?.allow)) {
      best = rule;
      bestLength = length;
    }
  }
  return best?.allow ?? true;
}
