import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { NodeHtmlMarkdown } from "node-html-markdown";

const markdown = new NodeHtmlMarkdown({ keepDataImages: false, maxConsecutiveNewlines: 2 });

/** Tags that never carry readable text. */
const NOISE = "script, style, noscript, template, iframe, object, embed, svg, canvas";

/** linkedom only builds `document.body` for a whole document, so wrap fragments. */
function parse(html: string) {
  if (/<html[\s>]/i.test(html)) return parseHTML(html);
  if (/<body[\s>]/i.test(html)) return parseHTML(`<!doctype html><html>${html}</html>`);
  return parseHTML(`<!doctype html><html><head></head><body>${html}</body></html>`);
}

/**
 * The page as Markdown for a model: the main article when Readability finds
 * one, otherwise the whole body, with the page title on top.
 */
export function htmlToMarkdown(html: string): string {
  const { document } = parse(html);
  for (const node of document.querySelectorAll(NOISE)) node.remove();
  const pageTitle = (document.querySelector("title")?.textContent ?? "").trim();

  let title = pageTitle;
  let body: string | undefined;
  try {
    // Readability changes the document it reads, so give it a copy.
    const copy = parseHTML(document.toString()).document;
    const article = new Readability(copy as unknown as ConstructorParameters<typeof Readability>[0], {
      charThreshold: 200,
    }).parse();
    if (article?.content && (article.textContent ?? "").trim().length >= 200) {
      body = article.content;
      title = (article.title ?? "").trim() || pageTitle;
    }
  } catch {
    // Readability gave up on this page; fall back to the whole body.
  }
  const html2: string = body ?? document.body?.innerHTML ?? document.toString();

  const text = markdown.translate(html2).trim();
  if (title && !text.startsWith(`# ${title}`)) return `# ${title}\n\n${text}`.trim();
  return text;
}

/** Visible text only, with whitespace collapsed. For the `fetch_text` compatibility tool. */
export function htmlToText(html: string): string {
  const { document } = parse(html);
  for (const node of document.querySelectorAll(NOISE)) node.remove();
  const text = document.body?.textContent ?? document.documentElement?.textContent ?? "";
  return text
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Whether a body that came with no useful Content-Type looks like an HTML page. */
export function looksLikeHtml(text: string): boolean {
  const start = text.replace(/^﻿/, "").trimStart().slice(0, 100).toLowerCase();
  return start.startsWith("<!doctype html") || start.startsWith("<html") || start.includes("<html");
}
