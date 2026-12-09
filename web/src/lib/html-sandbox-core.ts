/**
 * The pure part of the HTML preview: what a blog draft looks like inside the sandbox, without a
 * DOM. Kept separate so the contract suite (Node, no window) can test the wrapping and the
 * fallback sanitiser that runs when DOMPurify is not available.
 *
 * Defence in depth: the frame is `sandbox=""` (no scripts, no same-origin), the document carries
 * a `default-src 'none'` CSP, and the markup is sanitised before it is written. Any one of the
 * three would already stop a script; the three together mean a pasted draft cannot reach the
 * workspace even if one layer is relaxed by a future browser.
 */

const UNSAFE_BLOCK = /<\s*(script|iframe|object|embed|form|base|link|meta)\b[\s\S]*?<\s*\/\s*\1\s*>/gi;
const UNSAFE_SELF_CLOSING = /<\s*(script|iframe|object|embed|form|base|link|meta)\b[^>]*\/?>/gi;
const EVENT_ATTR = /\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URL = /\b(href|src|xlink:href)\s*=\s*("|')?\s*javascript:[^"'>\s]*/gi;

/** Strip the constructs a browser would execute. Regex only — DOMPurify does this properly. */
export function stripUnsafeHtml(html: string): string {
  return html
    .replace(UNSAFE_BLOCK, "")
    .replace(UNSAFE_SELF_CLOSING, "")
    .replace(/<\s*style\b[\s\S]*?<\s*\/\s*style\s*>/gi, (match) => match) // keep layout CSS
    .replace(EVENT_ATTR, "")
    .replace(JS_URL, '$1="#"');
}

export interface SandboxDocumentOptions {
  /** Page colour of the reading theme, so the draft is not a white card in a dark note. */
  background?: string;
  color?: string;
  /** Extra height hint for the frame's own layout, not for the parent. */
  maxHeight?: number;
}

/**
 * Wrap a fragment in a complete document for `iframe srcDoc`.
 *
 * The wrapper owns the typography (a draft copied to a blog is usually plain `<h2>`/`<p>`/`<ul>`),
 * keeps inline CSS from the draft intact, and limits images to the frame width. Scripts are
 * refused by both the CSP below and the frame's empty sandbox.
 */
export function buildSandboxDocument(html: string, options: SandboxDocumentOptions = {}): string {
  const background = options.background ?? "transparent";
  const color = options.color ?? "inherit";
  return [
    "<!doctype html>",
    '<html lang="ko"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: https:; style-src \'unsafe-inline\' https:; font-src https: data:">',
    "<style>",
    `html,body{margin:0;padding:0;background:${background};color:${color};}`,
    "body{padding:14px;font:14px/1.75 'Pretendard Variable',Pretendard,-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;word-break:keep-all;overflow-wrap:break-word;}",
    "img{max-width:100%;height:auto;border-radius:8px;}",
    "h1,h2,h3{line-height:1.35;margin:1.1em 0 .5em;}h1{font-size:1.5em;}h2{font-size:1.25em;}h3{font-size:1.1em;}",
    "p{margin:.6em 0;}ul,ol{padding-left:1.3em;margin:.6em 0;}blockquote{margin:.8em 0;padding-left:.8em;border-left:3px solid currentColor;opacity:.75;}",
    "table{border-collapse:collapse;}td,th{border:1px solid rgba(127,127,127,.35);padding:4px 8px;}",
    "pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}pre{overflow:auto;padding:10px;border-radius:8px;background:rgba(127,127,127,.12);}",
    "</style></head><body>",
    html,
    "</body></html>",
  ].join("");
}

/** A filename or fence language reads as HTML. */
export function looksLikeHtml(nameOrLang: string | null | undefined): boolean {
  const value = String(nameOrLang ?? "").trim().toLowerCase();
  if (!value) return false;
  return value === "html" || value === "htm" || value.endsWith(".html") || value.endsWith(".htm") || value === "xhtml";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Inline markdown → HTML for the export path (bold, italic, code, links, wikilinks). */
function inlineToHtml(text: string): string {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/\[\[([^\]]+)\]\]/g, (_m, title: string) => `<span class="wikilink">${title}</span>`);
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
    const safe = /^(https?:|mailto:|#|\/)/i.test(href) ? href : "#";
    return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  return out;
}

/**
 * A note's Markdown as an HTML fragment for a blog editor (Tistory, WordPress, a draft email).
 *
 * Deliberately small: the block shapes a Braidlog note actually uses (headings, paragraphs,
 * lists, quotes, fences, tables), with every character escaped before any tag is added — the
 * export is content, so a `<script>` written in a note stays as text.
 */
export function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let quote: string[] = [];
  let fence: { lang: string; body: string[] } | null = null;
  let table: string[][] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    out.push(`<p>${inlineToHtml(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    const tag = list.ordered ? "ol" : "ul";
    out.push(`<${tag}>${list.items.map((item) => `<li>${inlineToHtml(item)}</li>`).join("")}</${tag}>`);
    list = null;
  };
  const flushQuote = () => {
    if (quote.length === 0) return;
    out.push(`<blockquote>${quote.map((line) => `<p>${inlineToHtml(line)}</p>`).join("")}</blockquote>`);
    quote = [];
  };
  const flushTable = () => {
    if (table.length === 0) return;
    const [header, ...rows] = table;
    const head = `<thead><tr>${header.map((cell) => `<th>${inlineToHtml(cell)}</th>`).join("")}</tr></thead>`;
    const body = `<tbody>${rows
      .filter((row) => !row.every((cell) => /^:?-{2,}:?$/.test(cell.trim())))
      .map((row) => `<tr>${row.map((cell) => `<td>${inlineToHtml(cell)}</td>`).join("")}</tr>`)
      .join("")}</tbody>`;
    out.push(`<table>${head}${body}</table>`);
    table = [];
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
    flushTable();
  };

  for (const raw of lines) {
    const line = raw;
    if (fence) {
      if (/^\s*(```|~~~)\s*$/.test(line)) {
        out.push(`<pre><code>${escapeHtml(fence.body.join("\n"))}</code></pre>`);
        fence = null;
      } else {
        fence.body.push(line);
      }
      continue;
    }
    const fenceOpen = /^\s*(```|~~~)\s*([\w-]*)\s*$/.exec(line);
    if (fenceOpen) {
      flushAll();
      fence = { lang: fenceOpen[2] ?? "", body: [] };
      continue;
    }
    if (line.trim() === "") {
      flushAll();
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushParagraph();
      flushList();
      flushQuote();
      table.push(line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      out.push(`<h${level}>${inlineToHtml(heading[2])}</h${level}>`);
      continue;
    }
    const quoted = /^\s*>\s?(.*)$/.exec(line);
    if (quoted) {
      flushParagraph();
      flushList();
      quote.push(quoted[1]);
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || ordered) {
      flushParagraph();
      flushQuote();
      const isOrdered = Boolean(ordered);
      if (!list || list.ordered !== isOrdered) {
        flushList();
        list = { ordered: isOrdered, items: [] };
      }
      list.items.push((bullet ?? ordered)![1]);
      continue;
    }
    flushList();
    flushQuote();
    paragraph.push(line.trim());
  }
  if (fence) out.push(`<pre><code>${escapeHtml(fence.body.join("\n"))}</code></pre>`);
  flushAll();
  return out.join("\n");
}
