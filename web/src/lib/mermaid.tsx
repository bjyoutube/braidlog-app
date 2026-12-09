import { useEffect, useRef, useState } from "react";

/**
 * Mermaid diagrams inside note bodies (C2).
 *
 * ` ```mermaid ` blocks used to render as plain code. The renderer is imported only when a note
 * actually contains a diagram, so the ~1 MB mermaid bundle never reaches a page that has none.
 * `securityLevel: "strict"` keeps mermaid from emitting click handlers or raw HTML from note
 * content, and any parse error falls back to the source text instead of an empty box.
 *
 * The diagram follows the page theme: mermaid's own `neutral` theme painted a white card into a
 * midnight note. `theme` is re-read before every render and a theme change re-renders the blocks.
 */
type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, text: string) => Promise<{ svg: string }>;
};

let mermaidPromise: Promise<MermaidApi> | null = null;
let mermaidSeq = 0;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => (mod.default ?? mod) as unknown as MermaidApi);
  }
  return mermaidPromise;
}

/** The page's own surface decides the diagram theme, not the OS preference. */
function diagramTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "light";
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(raw);
  if (!hex) return "light";
  const n = parseInt(hex[1], 16);
  const luminance = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return luminance < 128 ? "dark" : "light";
}

function initialize(api: MermaidApi, theme: "dark" | "light") {
  const css = (name: string, fallback: string) =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  api.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: theme === "dark" ? "dark" : "neutral",
    fontFamily: "inherit",
    flowchart: { htmlLabels: false, useMaxWidth: true },
    sequence: { useMaxWidth: true },
    gantt: { useMaxWidth: true },
    themeVariables: {
      background: "transparent",
      primaryTextColor: css("--text", theme === "dark" ? "#E2E8F0" : "#1C1B1B"),
      lineColor: css("--border", "#E2E8F0"),
      fontSize: "13px",
    },
  });
}

const MAX_DIAGRAM_CHARS = 20_000;

export function MermaidBlock({ code, errorLabel }: { code: string; errorLabel?: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(() => diagramTheme());
  const mounted = useRef(true);
  const idRef = useRef(`braidlog-mermaid-${++mermaidSeq}`);

  // A reader who switches theme while a diagram is on screen gets the matching diagram.
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      const next = diagramTheme();
      setTheme((current) => (current === next ? current : next));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    mounted.current = true;
    setSvg(null);
    setFailed(false);
    const source = code.trim();
    if (!source || source.length > MAX_DIAGRAM_CHARS) {
      setFailed(true);
      return () => {
        mounted.current = false;
      };
    }
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        initialize(mermaid, theme);
        const result = await mermaid.render(`${idRef.current}-${Date.now()}`, source);
        if (mounted.current) setSvg(result.svg);
      } catch {
        if (mounted.current) setFailed(true);
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [code, theme]);

  if (failed || !svg) {
    return (
      <div className="flex flex-col gap-1">
        {failed && (
          <span className="text-xs" style={{ color: "var(--muted)" }}>
            {errorLabel ?? "Diagram could not be rendered"}
          </span>
        )}
        <pre
          className="stitch-font-mono overflow-x-auto rounded-lg border p-3 text-[12px] leading-relaxed"
          style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
        >
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  return (
    <div
      className="mermaid-scroll my-1 rounded-lg border p-2"
      style={{ backgroundColor: "transparent", borderColor: "var(--border)" }}
      // Mermaid output is generated SVG with `securityLevel: "strict"` (no scripts, no event
      // handlers); the source text is what the reader already has in the note.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
