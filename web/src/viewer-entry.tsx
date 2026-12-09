import { createRoot, type Root } from "react-dom/client";
import { DocViewerDialog } from "./lib/doc-viewer-impl";

type DocViewerRequest = {
  url: string;
  name: string;
  locale: string;
  labels: { loading: string; failed: string; download: string; close: string; retry: string };
  onClose?: () => void;
};

/**
 * The viewer bundle's public surface: one overlay root appended to `<body>`, opened and closed
 * by the app through `window.__braidlogViewer`. Everything the office renderers need is inside
 * this bundle, so the main app stays free of pdf.js, the Hangul WASM and the office renderers.
 */
let host: HTMLDivElement | null = null;
let root: Root | null = null;
let current: DocViewerRequest | null = null;

function ensureRoot(): Root {
  if (!host) {
    host = document.createElement("div");
    host.id = "braidlog-doc-viewer";
    document.body.appendChild(host);
    root = createRoot(host);
  }
  return root!;
}

function render(request: DocViewerRequest | null) {
  const mount = ensureRoot();
  if (!request) {
    mount.render(null);
    return;
  }
  mount.render(
    <DocViewerDialog
      open
      url={request.url}
      name={request.name}
      locale={request.locale}
      labels={request.labels}
      onClose={() => close()}
    />,
  );
}

export function open(request: DocViewerRequest) {
  current = request;
  render(current);
}

export function close() {
  const onClose = current?.onClose;
  current = null;
  render(null);
  onClose?.();
}

window.__braidlogViewer = { open, close };
