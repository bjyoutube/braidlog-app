import { FileViewer } from "@file-viewer/react";
import type { FileViewerHandle, ViewerOptions, ViewerState } from "@file-viewer/react";
import { useMemo, useRef, useState } from "react";
import hangulWorkerUrl from "@file-viewer/renderer-hangul/worker/hangul.worker.js?url";
import { configuredFileViewerRenderers } from "virtual:file-viewer-renderers";
import { isPreviewableDocument } from "./doc-kinds";

/**
 * C1: in-browser document preview for note attachments — PDF, Word, Excel, and Hangul
 * HWP/HWPX — ported from the Supernote v1 codebase.
 *
 * Everything renders in the browser; no file leaves for a conversion service. Only
 * `@file-viewer/*` (Apache-2.0) and its MIT dependencies are used — the AGPL packages
 * (`cad-viewer`, `dwf-viewer`) are deliberately not installed and not imported.
 *
 * This module is the lazy chunk: `App` reaches it through `React.lazy`, so a reader who never
 * opens an attachment never downloads the office renderers.
 */

/** Is this URL a document the viewer can open more usefully than a raw download? */
export { isPreviewableDocument };

function resolvedTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(raw);
  if (!hex) return "light";
  const n = parseInt(hex[1], 16);
  const luminance = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return luminance < 128 ? "dark" : "light";
}

/**
 * The words the viewer draws itself (pdf.js toolbar and its search box). The app is five
 * languages; a Korean reader should not meet an English "Search document" inside a note.
 */
const VIEWER_WORDS: Record<string, Record<string, string>> = {
  ko: {
    "toolbar.search": "검색",
    "toolbar.searchPlaceholder": "문서에서 찾기",
    "toolbar.searchPrevious": "이전 결과",
    "toolbar.searchNext": "다음 결과",
    "toolbar.searchClose": "검색 닫기",
    "pdf.toolbar.toggleNavigation": "쪽 목록",
    "pdf.toolbar.previousPage": "이전 쪽",
    "pdf.toolbar.nextPage": "다음 쪽",
    "pdf.toolbar.fitWidth": "너비에 맞추기",
    "pdf.toolbar.zoomOut": "축소",
    "pdf.toolbar.zoomIn": "확대",
    "pdf.toolbar.rotateLeft": "왼쪽으로 회전",
    "pdf.toolbar.rotateRight": "오른쪽으로 회전",
    "pdf.nav.pagesTab": "쪽",
    "pdf.nav.outlineTab": "목차",
  },
  ja: {
    "toolbar.search": "検索",
    "toolbar.searchPlaceholder": "文書内を検索",
    "pdf.toolbar.previousPage": "前のページ",
    "pdf.toolbar.nextPage": "次のページ",
    "pdf.toolbar.fitWidth": "幅に合わせる",
    "pdf.toolbar.zoomOut": "縮小",
    "pdf.toolbar.zoomIn": "拡大",
  },
  zh: {
    "toolbar.search": "搜索",
    "toolbar.searchPlaceholder": "在文档中查找",
    "pdf.toolbar.previousPage": "上一页",
    "pdf.toolbar.nextPage": "下一页",
    "pdf.toolbar.fitWidth": "适应宽度",
    "pdf.toolbar.zoomOut": "缩小",
    "pdf.toolbar.zoomIn": "放大",
  },
  es: {
    "toolbar.search": "Buscar",
    "toolbar.searchPlaceholder": "Buscar en el documento",
    "pdf.toolbar.previousPage": "Página anterior",
    "pdf.toolbar.nextPage": "Página siguiente",
    "pdf.toolbar.fitWidth": "Ajustar al ancho",
    "pdf.toolbar.zoomOut": "Alejar",
    "pdf.toolbar.zoomIn": "Acercar",
  },
};

function viewerMessages(locale: string): ViewerOptions["messages"] {
  const words = VIEWER_WORDS[locale.split("-")[0]];
  if (!words) return undefined;
  return ((key: string) => words[key]) as unknown as ViewerOptions["messages"];
}

/**
 * One options object for every surface, so a note attachment and the test page look alike.
 *
 * The document itself is always rendered on paper: a PDF's own page is white and an XLSX cell
 * is black text, so the viewer's dark mode inverted one and hid the other (1.18:1). The app
 * chrome around it stays in the reader's theme.
 */
export function documentViewerOptions(_theme: "light" | "dark", locale: string): ViewerOptions {
  return {
    locale,
    theme: "light",
    messages: viewerMessages(locale),
    rendererMode: "replace",
    renderers: configuredFileViewerRenderers as unknown as ViewerOptions["renderers"],
    // One toolbar: the app's own header already carries the only download and close button.
    toolbar: { download: false, print: false, exportHtml: false, theme: false, zoom: true, search: true },
    search: true,
    // A page wider than a 390 px phone opens fitted to the screen width, not at 100%.
    fit: { mode: "width", padding: 8, minScale: 0.35 },
    zoomGestures: true,
    styleIsolation: "shadow",
    ui: { density: "compact", surfaceBackground: "#ffffff" },
    // The Hangul renderer resolves its worker from a fixed path the Vite plugin does not copy
    // (the package ships no capability manifest), so the bundled worker URL is passed directly.
    hangul: { workerUrl: hangulWorkerUrl },
    // pdf.js resolves `/vendor/pdf/...` from the site root; the viewer build puts those assets
    // under `/viewer/vendor`, so it asked for a missing file that the SPA fallback answered with
    // index.html ("Expected a JavaScript module… text/html"). Point it at what actually exists.
    pdf: {
      workerUrl: "/viewer/vendor/pdf/pdf.worker.mjs",
      assetBaseUrl: "/viewer/vendor/pdf/",
      cMapUrl: "/viewer/vendor/pdf/cmaps/",
      wasmUrl: "/viewer/vendor/pdf/wasm/",
      // A document is paper in every theme; inverting it hides XLSX text.
      darkMode: false,
    },
  };
}

export function DocViewerDialog({
  open,
  url,
  name,
  locale,
  labels,
  onClose,
}: {
  open: boolean;
  url: string;
  name: string;
  locale: string;
  labels: { loading: string; failed: string; download: string; close: string; retry: string };
  onClose: () => void;
}) {
  const viewerRef = useRef<FileViewerHandle | null>(null);
  const [state, setState] = useState<ViewerState | null>(null);
  const [ready, setReady] = useState(false);
  // Retry means a real re-mount, not a message: bumping the key builds the renderer again.
  const [reloadKey, setReloadKey] = useState(0);
  const theme = useMemo(() => resolvedTheme(), [open]);
  const options = useMemo(() => documentViewerOptions(theme, locale), [theme, locale]);

  if (!open) return null;
  // A pdf renderer reports a failed load as a *complete* load with no document behind it: a 404
  // attachment and an unreadable file both end in `ready: true, error: null`, so the failure UI
  // never appeared and the reader got a blank sheet with the renderer's own terse message. A pdf
  // that actually has pages can always zoom; one that rendered nothing cannot. (An hwpx reports
  // the same flags, so the check stays on the format that has pages.)
  const pdfWithoutPages =
    Boolean(state?.ready) &&
    state?.lifecycle?.type === "pdf" &&
    Boolean(state?.availability) &&
    state.availability?.zoom === false &&
    state.availability?.zoomReset === false;
  const failed = (Boolean(state?.error) && !ready) || pdfWithoutPages;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sn2-doc-title"
      className="fixed inset-0 z-[70] flex flex-col bg-black/60 p-0 backdrop-blur-sm sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden border-0 sm:rounded-2xl sm:border"
        style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
      >
        <header
          className="flex h-12 shrink-0 items-center gap-2 border-b px-3"
          style={{ borderColor: "var(--border)" }}
        >
          <span id="sn2-doc-title" className="min-w-0 flex-1 truncate text-[13px] font-semibold">{name}</span>
          <a
            href={url}
            download
            aria-label={labels.download}
            className="stitch-btn h-11 border px-3 text-[12px]"
            style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            {labels.download}
          </a>
          <button
            type="button"
            aria-label={labels.close}
            onClick={onClose}
            className="stitch-btn h-11 w-11 border hover:opacity-80"
            style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            ✕
          </button>
        </header>
        <div className="relative min-h-0 flex-1">
          {!ready && !failed && (
            <p className="absolute inset-0 flex items-center justify-center text-xs" style={{ color: "var(--muted)" }}>
              {labels.loading}
            </p>
          )}
          {failed && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-sm font-medium" style={{ color: "var(--text)" }}>{labels.failed}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setReady(false);
                    setState(null);
                    setReloadKey((n) => n + 1);
                  }}
                  className="stitch-btn h-11 px-4 text-xs font-semibold text-white hover:opacity-90"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {labels.retry}
                </button>
                <a
                  href={url}
                  download
                  className="stitch-btn h-11 border px-4 text-xs"
                  style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)", color: "var(--text)" }}
                >
                  {labels.download}
                </a>
              </div>
            </div>
          )}
          <div className={failed ? "invisible size-full" : "size-full"}>
            <FileViewer
              key={reloadKey}
              ref={viewerRef}
              className="size-full [&>div]:size-full"
              filename={name}
              url={url}
              options={options}
              onStateChange={(next: ViewerState) => {
                setState(next);
                if (next.ready) setReady(true);
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export default DocViewerDialog;
