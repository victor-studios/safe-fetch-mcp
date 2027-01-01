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
    }
    // Other records (Sitemap, Crawl-delay) do not end a list of user-agent lines.
  }
  return groups;
}

function rulesFor(groups: Group[], tokens: readonly string[]): Rule[] {
  const wanted = tokens.map((t) => t.toLowerCase());
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && wanted.includes(a)));
  if (specific.length > 0) return specific.flatMap((g) => g.rules);
  return groups.filter((g) => g.agents.includes("*")).flatMap((g) => g.rules);
}

/**
 * One spelling for paths that mean the same: characters a URL carries
 * percent-encoded are encoded (`/café` is `/caf%C3%A9`), and percent-escapes of
 * unreserved characters are decoded (`/%7Efoo` is `/~foo`).
 */
function normalise(path: string): string {
  return path
    .replace(/[^\x21-\x7e]+|["$'<>\\^`{|}]/g, (text) => (text === "'" ? "%27" : encodeURIComponent(text)))
    .replace(/%([0-9a-fA-F]{2})/g, (match, hex: string) => {
      const char = String.fromCharCode(Number.parseInt(hex, 16));
      return /[A-Za-z0-9\-._~]/.test(char) ? char : match.toUpperCase();
    });
}

interface Pattern {
  /** The literal texts between the `*` wildcards. */
  parts: string[];
  anchored: boolean;
  length: number;
}

function compile(pattern: string): Pattern {
  const anchored = pattern.endsWith("$");
  const body = normalise(anchored ? pattern.slice(0, -1) : pattern);
  return { parts: body.split("*"), anchored, length: body.length + (anchored ? 1 : 0) };
}

/**
 * Taking the first place where each part fits is enough, so there is no going
 * back: a rule with many wildcards costs no more than a plain one. (A regular
 * expression can take minutes on such a rule.)
 */
function matches({ parts, anchored }: Pattern, path: string): boolean {
  const [first = "", ...rest] = parts;
  if (!path.startsWith(first)) return false;
  const last = anchored ? rest.pop() : undefined;
  if (anchored && last === undefined) return path === first;
  let position = first.length;
  for (const part of rest) {
    const found = path.indexOf(part, position);
    if (found < 0) return false;
    position = found + part.length;
  }
  return last === undefined || (path.length - last.length >= position && path.endsWith(last));
}

/** Whether `url` may be fetched by a crawler with one of `tokens`, per this robots.txt. */
export function isAllowedByRobots(robotsTxt: string, url: URL, tokens: readonly string[]): boolean {
  // A `*` in the URL is a plain character, which a rule can write as `%2A`.
  const path = normalise((url.pathname || "/") + url.search).replaceAll("*", "%2A");
  if (path === "/robots.txt") return true;
  let best: Rule | undefined;
  let bestLength = -1;
  for (const rule of rulesFor(parseRobots(robotsTxt), tokens)) {
    const pattern = compile(rule.pattern);
    if (!matches(pattern, path)) continue;
    const { length } = pattern;
    if (length > bestLength || (length === bestLength && rule.allow && !best?.allow)) {
      best = rule;
      bestLength = length;
    }
  }
  return best?.allow ?? true;
}
