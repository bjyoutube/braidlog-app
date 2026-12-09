import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { isTableDelimiterRow, parseInlineLink, splitTableRow } from "./markdown-inline";
import { isSafeUrl as isSafeMarkdownUrl } from "./safe-url";
import { isPreviewableDocument } from "./doc-kinds";
import { MermaidBlock } from "./mermaid";
import { HtmlSandbox } from "./html-sandbox";
import { looksLikeHtml } from "./html-sandbox-core";

type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[]; tasks: Array<number | null> }
  | { type: "quote"; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "table"; header: string[]; rows: string[][] }
  | { type: "image"; alt: string; src: string }
  | { type: "hr" }
  | { type: "spacer" };

/** Group lines into block-level elements (fences, tables, lists, headings). */
function parseBlocks(content: string): Block[] {
  const lines = content.split(/\r?\n/);
  const blocks: Block[] = [];
  let taskCount = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      if (blocks[blocks.length - 1]?.type !== "spacer") blocks.push({ type: "spacer" });
      i++;
      continue;
    }

    const fence = /^(```|~~~)\s*([\w-]*)/.exec(line);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^(```|~~~)/.test(lines[i].trim())) {
        code.push(lines[i]);
        i++;
      }
      i++; // closing fence
      blocks.push({ type: "code", lang: fence[2] ?? "", code: code.join("\n") });
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2].trim() });
      i++;
      continue;
    }

    if (/^\|.*\|$/.test(line) && i + 1 < lines.length && isTableDelimiterRow(splitTableRow(lines[i + 1].trim()))) {
      const header = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\|.*\|$/.test(lines[i].trim())) {
        rows.push(splitTableRow(lines[i].trim()));
        i++;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }

    if (/^>\s?/.test(line)) {
      const parts: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        parts.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", text: parts.join(" ") });
      continue;
    }

    if (/^([-*+])\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      const ordered = /^\d+\.\s+/.test(line);
      const items: string[] = [];
      const re = ordered ? /^\d+\.\s+/ : /^[-*+]\s+/;
      while (i < lines.length && re.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(re, ""));
        i++;
      }
      // Task items (`- [ ] done?`) are numbered across the whole document so a click can be
      // mapped back to the right source line in the original markdown.
      const tasks = items.map((item) => {
        if (!/^\[[ xX]\]\s+/.test(item)) return null;
        const index = taskCount++;
        return index;
      });
      blocks.push({ type: "list", ordered, items, tasks });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    const image = /^!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)$/.exec(line);
    if (image) {
      blocks.push({ type: "image", alt: image[1], src: image[2] });
      i++;
      continue;
    }

    blocks.push({ type: "paragraph", text: line });
    i++;
  }
  return blocks;
}

/**
 * M5: only http(s) (and mailto for links) or same-origin relative targets may become live URLs.
 * `javascript:`, `data:`, `vbscript:` and friends render as plain text instead.
 */
function isSafeUrl(raw: string, opts?: { mailto?: boolean }): boolean {
  return isSafeMarkdownUrl(raw, opts);
}

/**
 * #18: an image written into a note belongs to whoever wrote the note, and a third-party URL
 * would tell that host the visitor's IP and reading time the moment the note opens. Only
 * same-origin images (attachments under `/api/v1/files/`, `/logo.png`, relative paths) load on
 * their own; an external `https://` image renders as a click-to-load placeholder instead.
 */
function isExternalImage(src: string): boolean {
  const compact = src.trim().replace(/[\u0000-\u0020\u007f]/g, "");
  if (compact.startsWith("//") || compact.startsWith("/\\") || compact.startsWith("\\\\")) return true;
  if (!/^https?:\/\//i.test(compact)) return false;
  if (typeof window === "undefined") return true;
  try {
    return new URL(compact, window.location.href).origin !== window.location.origin;
  } catch {
    return true;
  }
}

/** An image that only fetches a third-party host after an explicit click. */
function MarkdownImage({
  src,
  alt,
  onClick,
  className,
  style,
  label,
}: {
  src: string;
  alt: string;
  onClick?: () => void;
  className: string;
  style?: CSSProperties;
  label: string;
}) {
  const [allowed, setAllowed] = useState(() => !isExternalImage(src));
  if (!allowed) {
    return (
      <button
        type="button"
        onClick={() => setAllowed(true)}
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-dashed px-2.5 py-1.5 text-left text-xs"
        style={{ borderColor: "var(--border)", color: "var(--muted)", backgroundColor: "var(--surface-2)" }}
        title={src}
      >
        <span aria-hidden="true">🖼</span>
        <span className="min-w-0 truncate">{alt || label}</span>
        <span className="shrink-0 opacity-70">· {label}</span>
      </button>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onClick={onClick}
      className={className}
      style={style}
    />
  );
}

function renderInline(
  text: string,
  onWikiClick?: (title: string) => void,
  keyPrefix = "i",
  onImageClick?: (src: string, alt: string) => void,
  imageLabel = "Load external image",
  onFileClick?: (url: string, name: string) => void,
): ReactNode[] {
  const parts: ReactNode[] = [];
  // Link/image targets may contain balanced parentheses (`.../Foo_(bar)`), so the URL part is
  // matched as one level of nesting instead of `[^)]+`, which stopped at the first `)`.
  // A wikilink target may contain `[`/`]` (titles like `[아이디어] …`, `[리나] …` are the
  // norm here), so the link alternative is lazy and stops at the first `]]` on the line rather
  // than refusing every bracket inside the title.
  const re = /(\[\[[^\n]+?\]\]|!\[[^\]]*\]\(((?:[^()]|\([^()]*\))*)\)|\[[^\]]+\]\(((?:[^()]|\([^()]*\))*)\)|\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) parts.push(text.slice(last, idx));
    const tok = m[0];
    const k = `${keyPrefix}-${key++}`;
    if (tok.startsWith("[[") && tok.endsWith("]]")) {
      const target = tok.slice(2, -2).trim();
      parts.push(
        <button
          key={k}
          type="button"
          onClick={() => onWikiClick?.(target)}
          className="rounded px-1 font-medium underline decoration-dotted underline-offset-2"
          style={{ color: "var(--accent-soft-text)", backgroundColor: "var(--surface-2)" }}
        >
          [[{target}]]
        </button>,
      );
    } else if (tok.startsWith("![") && tok.endsWith(")")) {
      const link = parseInlineLink(tok);
      const mm = link ? [tok, link.label, link.url] : null;
      if (mm) {
        // Safety first: `isPreviewableDocument` only looks at the extension, so a
        // `javascript:` or protocol-relative URL ending in `.pdf` would otherwise skip the URL
        // check entirely and reach the viewer.
        if (isSafeUrl(mm[2]) && onFileClick && isPreviewableDocument(mm[2])) {
          // `![report](...pdf)` is a document, not an image: open it in the viewer.
          parts.push(
            <button
              key={k}
              type="button"
              onClick={() => onFileClick(mm[2], mm[1] || mm[2])}
              className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-dashed px-2.5 py-1.5 text-left text-xs"
              style={{ borderColor: "var(--border)", color: "var(--accent-soft-text)", backgroundColor: "var(--surface-2)" }}
              title={mm[2]}
            >
              <span aria-hidden="true">📄</span>
              <span className="min-w-0 truncate">{mm[1] || mm[2]}</span>
            </button>,
          );
        } else if (isSafeUrl(mm[2])) {
          parts.push(
            <MarkdownImage
              key={k}
              src={mm[2]}
              alt={mm[1]}
              label={imageLabel}
              onClick={() => onImageClick?.(mm[2], mm[1])}
              className={`my-1 inline-block max-h-64 max-w-full rounded-lg border ${onImageClick ? "cursor-zoom-in" : ""}`}
              style={{ borderColor: "var(--border)" }}
            />,
          );
        } else {
          // Unsafe image target: show what was written, without fetching or executing it.
          parts.push(
            <span key={k} className="text-xs" style={{ color: "var(--muted)" }}>
              {mm[1] || mm[2]}
            </span>,
          );
        }
      }
    } else if (tok.startsWith("[") && tok.endsWith(")")) {
      const link = parseInlineLink(tok);
      const mm = link && !link.image ? [tok, link.label, link.url] : null;
      if (mm) {
        if (isSafeUrl(mm[2], { mailto: true })) {
          // C1: a link to an office/PDF attachment opens the in-browser viewer instead of
          // downloading the file; everything else stays an ordinary link.
          if (onFileClick && isPreviewableDocument(mm[2])) {
            parts.push(
              <button
                key={k}
                type="button"
                onClick={() => onFileClick(mm[2], mm[1] || mm[2])}
                className="inline-flex max-w-full items-center gap-1 rounded px-1 font-medium underline underline-offset-2"
                style={{ color: "var(--accent-soft-text)" }}
                title={mm[2]}
              >
                <span aria-hidden="true">📄</span>
                <span className="min-w-0 truncate">{mm[1]}</span>
              </button>,
            );
          } else {
            parts.push(
              <a
                key={k}
                href={mm[2]}
                target="_blank"
                rel="noreferrer noopener"
                className="font-medium underline underline-offset-2"
                style={{ color: "var(--accent-soft-text)" }}
              >
                {mm[1]}
              </a>,
            );
          }
        } else {
          parts.push(
            <span key={k} className="underline decoration-dotted underline-offset-2" style={{ color: "var(--muted)" }}>
              {mm[1]}
            </span>,
          );
        }
      }
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      parts.push(<strong key={k}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      parts.push(
        <code
          key={k}
          className="rounded px-1 py-0.5 text-[12px]"
          style={{ backgroundColor: "var(--surface-2)" }}
        >
          {tok.slice(1, -1)}
        </code>,
      );
    }
    last = idx + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function MarkdownView({
  content,
  onWikiClick,
  onToggleTask,
  onImageClick,
  onFileClick,
  taskLabel,
  externalImageLabel,
  mermaidErrorLabel,
  htmlLabels,
}: {
  content: string;
  onWikiClick?: (title: string) => void;
  /** Clicking a `- [ ]` / `- [x]` checkbox reports its ordinal among task items. */
  onToggleTask?: (taskIndex: number) => void;
  /** Clicking an image opens the lightbox. */
  onImageClick?: (src: string, alt: string) => void;
  /** Clicking a document link opens the in-browser file viewer (C1). */
  onFileClick?: (url: string, name: string) => void;
  /** Localised accessible name for a checklist toggle. */
  taskLabel?: string;
  /** Localised call to action on a third-party image that has not been loaded yet. */
  externalImageLabel?: string;
  /** Localised fallback when a ```mermaid block cannot be rendered. */
  mermaidErrorLabel?: string;
  /** Labels for the HTML draft preview (`Copy HTML`, `Preview`, …). */
  htmlLabels?: { label: string; copy: string; copied: string; preview: string; source: string };
}) {
  const blocks = parseBlocks(content);
  const imageLabel = externalImageLabel ?? "Load external image";
  // Every inline run gets the same label, so a paragraph image is gated the same way as a list one.
  const ri = (text: string, key: string) =>
    renderInline(text, onWikiClick, key, onImageClick, imageLabel, onFileClick);
  return (
    <div className="flex flex-col gap-1.5 break-words text-sm leading-relaxed">
      {blocks.map((block, i) => {
        switch (block.type) {
          case "heading": {
            const inline = ri(block.text, `h${i}`);
            if (block.level === 1) {
              return (
                <h1 key={i} className="mt-1 text-xl font-bold">
                  {inline}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2 key={i} className="mt-3 text-lg font-bold">
                  {inline}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={i} className="mt-2 text-base font-semibold">
                  {inline}
                </h3>
              );
            }
            return (
              <h4 key={i} className="mt-2 text-sm font-semibold">
                {inline}
              </h4>
            );
          }
          case "paragraph":
            return <p key={i}>{ri(block.text, `p${i}`)}</p>;
          case "list":
            return block.ordered ? (
              <ol key={i} className="ml-5 flex list-decimal flex-col gap-1">
                {block.items.map((item, j) => (
                  <li key={j}>{ri(item, `o${i}-${j}`)}</li>
                ))}
              </ol>
            ) : (
              <ul key={i} className="ml-1 flex flex-col gap-1">
                {block.items.map((item, j) => {
                  const task = block.tasks[j];
                  const taskMatch = /^\[([ xX])\]\s+([\s\S]*)$/.exec(item);
                  if (taskMatch && task !== null) {
                    const done = taskMatch[1].trim().length > 0;
                    return (
                      <li key={j} className="flex items-start gap-2">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={done}
                          aria-label={taskLabel ?? "Toggle checklist item"}
                          disabled={!onToggleTask}
                          onClick={() => onToggleTask?.(task)}
                          className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border ${onToggleTask ? "cursor-pointer" : "cursor-default"}`}
                          style={{
                            borderColor: done ? "var(--accent)" : "var(--border)",
                            backgroundColor: done ? "var(--accent)" : "transparent",
                            color: "var(--bg)",
                          }}
                        >
                          {done && <span className="text-[12px] font-bold leading-none">✓</span>}
                        </button>
                        <span
                          className={`min-w-0 ${done ? "line-through opacity-60" : ""}`}
                        >
                          {ri(taskMatch[2], `u${i}-${j}`)}
                        </span>
                      </li>
                    );
                  }
                  return (
                    <li key={j} className="flex gap-2">
                      <span style={{ color: "var(--accent-soft-text)" }}>•</span>
                      <span className="min-w-0">{ri(item, `u${i}-${j}`)}</span>
                    </li>
                  );
                })}
              </ul>
            );
          case "quote":
            return (
              <blockquote
                key={i}
                className="border-l-2 pl-3 text-[13px] italic"
                style={{ borderColor: "var(--accent)", color: "var(--muted)" }}
              >
                {ri(block.text, `q${i}`)}
              </blockquote>
            );
          case "code":
            if (block.lang.toLowerCase() === "mermaid") {
              return (
                <MermaidBlock
                  key={i}
                  code={block.code}
                  errorLabel={mermaidErrorLabel}
                />
              );
            }
            // A ```html block is a draft to look at, not source to scroll: render it in the
            // sandboxed frame with a one-press "Copy HTML" for a blog editor.
            if (looksLikeHtml(block.lang)) {
              return (
                <HtmlSandbox
                  key={i}
                  html={block.code}
                  label={htmlLabels?.label ?? "HTML"}
                  copyLabel={htmlLabels?.copy ?? "Copy HTML"}
                  copiedLabel={htmlLabels?.copied ?? "Copied"}
                  previewLabel={htmlLabels?.preview ?? "Preview"}
                  sourceLabel={htmlLabels?.source ?? "HTML"}
                />
              );
            }
            return (
              <pre
                key={i}
                className="stitch-font-mono overflow-x-auto rounded-lg border p-3 text-[12px] leading-relaxed"
                style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
              >
                <code>{block.code}</code>
              </pre>
            );
          case "table":
            return (
              <div key={i} className="my-1 overflow-x-auto rounded-lg border" style={{ borderColor: "var(--border)" }}>
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead style={{ backgroundColor: "var(--surface-2)" }}>
                    <tr>
                      {block.header.map((cell, j) => (
                        <th key={j} className="whitespace-nowrap border-b px-2.5 py-1.5 font-semibold" style={{ borderColor: "var(--border)" }}>
                          {ri(cell, `th${i}-${j}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td key={c} className="border-b px-2.5 py-1.5 align-top" style={{ borderColor: "var(--border)" }}>
                            {ri(cell, `td${i}-${r}-${c}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "image":
            return isSafeUrl(block.src) ? (
              <MarkdownImage
                key={i}
                src={block.src}
                alt={block.alt}
                label={imageLabel}
                onClick={() => onImageClick?.(block.src, block.alt)}
                className={`max-h-[420px] max-w-full self-start rounded-lg border ${onImageClick ? "cursor-zoom-in" : ""}`}
                style={{ borderColor: "var(--border)" }}
              />
            ) : (
              <p key={i} className="text-xs" style={{ color: "var(--muted)" }}>
                {block.alt || block.src}
              </p>
            );
          case "hr":
            return <hr key={i} className="my-2" style={{ borderColor: "var(--border)" }} />;
          default:
            return <div key={i} className="h-1" />;
        }
      })}
    </div>
  );
}
