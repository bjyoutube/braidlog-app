import { useEffect, useRef, useState } from "react";
import { isPreviewableDocument } from "./doc-kinds";

/**
 * C1: the office/PDF/Hangul viewer entry the app talks to.
 *
 * The renderer graph (`@file-viewer/react` + preset-office + hangul renderer + pdf.js + WASM)
 * is compiled as its own library bundle (`/viewer/braidlog-viewer.js`, see
 * `vite.viewer.config.ts`) and loaded only when a document is actually opened. That keeps the
 * main app bundle small and its build light, and the browser never downloads the office code
 * for a reader who only reads notes.
 */

interface ViewerLabels {
  loading: string;
  failed: string;
  download: string;
  close: string;
  retry: string;
}

export interface DocViewerRequest {
  url: string;
  name: string;
  locale: string;
  labels: ViewerLabels;
  onClose?: () => void;
}

type ViewerApi = { open: (request: DocViewerRequest) => void; close: () => void };

const VIEWER_SCRIPT = "/viewer/braidlog-viewer.js";
let loadPromise: Promise<ViewerApi> | null = null;

function loadViewer(): Promise<ViewerApi> {
  if (window.__braidlogViewer) return Promise.resolve(window.__braidlogViewer);
  if (loadPromise) return loadPromise;
  loadPromise = new Promise<ViewerApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-braidlog-viewer]`);
    const script = existing ?? document.createElement("script");
    script.type = "module";
    script.src = VIEWER_SCRIPT;
    script.dataset.braidlogViewer = "1";
    const started = Date.now();
    let settled = false;
    /**
     * A failed load leaves nothing behind: the promise is dropped (so the next open starts a
     * fresh attempt) and the dead `<script>` is removed (a script element that already errored
     * never re-runs, so reusing it would fail forever).
     */
    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      window.clearInterval(timer);
      loadPromise = null;
      if (!window.__braidlogViewer) script.remove();
      reject(new Error(reason));
    };
    const timer = window.setInterval(() => {
      if (window.__braidlogViewer) {
        if (settled) return;
        settled = true;
        window.clearInterval(timer);
        resolve(window.__braidlogViewer);
      } else if (Date.now() - started > 15_000) {
        fail("viewer_load_timeout");
      }
    }, 50);
    script.addEventListener("error", () => fail("viewer_script_failed"), { once: true });
    if (!existing) document.head.appendChild(script);
  });
  return loadPromise;
}

/** Drop-in replacement for the old in-bundle dialog: same props, viewer loaded on demand. */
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
  labels: ViewerLabels;
  onClose: () => void;
}) {
  const [error, setError] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const labelsRef = useRef(labels);
  labelsRef.current = labels;

  useEffect(() => {
    if (!open) {
      window.__braidlogViewer?.close();
      return;
    }
    let alive = true;
    setError(false);
    void loadViewer()
      .then((viewer) => {
        if (!alive) return;
        viewer.open({
          url,
          name,
          locale,
          labels: labelsRef.current,
          onClose: () => {
            viewer.close();
            onCloseRef.current();
          },
        });
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [open, url, name, locale]);

  if (!open) return null;
  if (!error) return null;
  // The bundle itself could not load (offline, blocked): still offer the file.
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="sn2-doc-fallback-title" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4">
      <div className="stitch-card flex max-w-sm flex-col items-center gap-3 rounded-xl p-5 text-center">
        <p id="sn2-doc-fallback-title" className="text-sm font-medium" style={{ color: "var(--text)" }}>{labels.failed}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <a
            href={url}
            download
            className="stitch-btn h-11 border px-4 text-xs"
            style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            {labels.download}
          </a>
          <button
            type="button"
            onClick={onClose}
            className="stitch-btn h-11 border px-4 text-xs"
            style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            {labels.close}
          </button>
        </div>
      </div>
    </div>
  );
}

export { isPreviewableDocument };
export default DocViewerDialog;
