/**
 * An HTML draft preview: the fenced ```html block (or a `.html` attachment inside a note) drawn as
 * a page instead of as source, with one press to copy the sanitised HTML for a blog editor.
 *
 * Sanitising with DOMPurify happens here, in the browser; `html-sandbox-core.ts` owns the pure
 * wrapping so the contract suite can check it without a DOM. The frame is `sandbox=""`: no
 * scripts, no same-origin, no top navigation — a pasted draft is content, never code that runs.
 */

import { useEffect, useMemo, useState } from "react";
import DOMPurify from "dompurify";
import { Code2, Copy, Eye } from "lucide-react";
import { buildSandboxDocument, stripUnsafeHtml } from "./html-sandbox-core";

export interface HtmlSandboxProps {
  html: string;
  label: string;
  copyLabel: string;
  copiedLabel: string;
  previewLabel: string;
  sourceLabel: string;
  onCopy?: (text: string) => void;
  height?: number;
}

export function sanitizeDraftHtml(html: string): string {
  try {
    // `USE_PROFILES: { html: true }` keeps structure and inline CSS; scripts, event handlers and
    // `javascript:` URLs are removed by DOMPurify itself.
    return DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "base", "link", "meta"],
      FORBID_ATTR: ["srcdoc"],
    });
  } catch {
    return stripUnsafeHtml(html);
  }
}

export function HtmlSandbox({
  html,
  label,
  copyLabel,
  copiedLabel,
  previewLabel,
  sourceLabel,
  onCopy,
  height = 360,
}: HtmlSandboxProps) {
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [copied, setCopied] = useState(false);
  const clean = useMemo(() => sanitizeDraftHtml(html), [html]);
  // The frame has no access to the page's CSS variables, so the theme colours are read once and
  // passed in — a dark note should not show a glaring white draft.
  const [colors, setColors] = useState({ background: "transparent", color: "inherit" });
  useEffect(() => {
    if (typeof window === "undefined") return;
    const style = getComputedStyle(document.documentElement);
    setColors({
      background: style.getPropertyValue("--surface").trim() || "transparent",
      color: style.getPropertyValue("--text").trim() || "inherit",
    });
  }, []);
  const document_ = useMemo(() => buildSandboxDocument(clean, { ...colors, maxHeight: height }), [clean, colors, height]);

  const copy = async () => {
    const ok = await (async () => {
      try {
        await navigator.clipboard.writeText(clean);
        return true;
      } catch {
        return false;
      }
    })();
    if (!ok) return;
    setCopied(true);
    onCopy?.(clean);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border" style={{ borderColor: "var(--border)" }}>
      <div
        className="flex flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-1.5"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold" style={{ color: "var(--muted)" }}>
          <Code2 className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </span>
        <span className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMode((current) => (current === "preview" ? "source" : "preview"))}
            aria-pressed={mode === "preview"}
            className="stitch-btn h-7 gap-1 px-2 text-[11px]"
            style={{ backgroundColor: "var(--surface)" }}
          >
            {mode === "preview" ? <Eye className="size-3.5" aria-hidden="true" /> : <Code2 className="size-3.5" aria-hidden="true" />}
            {mode === "preview" ? previewLabel : sourceLabel}
          </button>
          <button
            type="button"
            onClick={() => void copy()}
            className="stitch-btn h-7 gap-1 px-2 text-[11px]"
            style={{ backgroundColor: "var(--surface)" }}
            aria-live="polite"
          >
            <Copy className="size-3.5" aria-hidden="true" />
            {copied ? copiedLabel : copyLabel}
          </button>
        </span>
      </div>
      {mode === "preview" ? (
        <iframe
          title={label}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={document_}
          className="block w-full bg-transparent"
          style={{ height, border: 0 }}
        />
      ) : (
        <pre
          className="stitch-font-mono max-h-80 overflow-auto p-3 text-[12px] leading-relaxed"
          style={{ backgroundColor: "var(--surface-2)" }}
        >
          <code>{clean}</code>
        </pre>
      )}
    </div>
  );
}

export default HtmlSandbox;
