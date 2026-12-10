// Response hardening: one policy string and the headers every response carries.
/**
 * Response hardening (audit L7). Inline styles are needed by the React UI and the Google Fonts
 * stylesheet is imported from `themes.css`; everything else stays same-origin, and
 * `Referrer-Policy: no-referrer` keeps note URLs from leaking to external images and links.
 */
/**
 * The inline theme bootstrap in `web/index.html`, allowed by its exact hash.
 *
 * `script-src 'self'` blocks inline scripts, which is the point — but the tiny script that sets
 * `data-theme` before the bundle loads has to run inline or the first paint flashes white. A hash
 * allowlists that one script and nothing else; the contract suite recomputes the hash from
 * `web/index.html` and fails if the two ever drift apart.
 */
export const THEME_BOOTSTRAP_CSP_HASH = "sha256-LBg3A12z2UcqBxuJBtmupdWTGcWv3OHEiMCANJdx7mk=";

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // `wasm-unsafe-eval` lets the PDF/Hangul renderers compile their own WASM; without it the
  // browser refuses WebAssembly.compile and the viewer cannot start (C1).
  `script-src 'self' 'wasm-unsafe-eval' '${THEME_BOOTSTRAP_CSP_HASH}'`,
  // themes.css imports Pretendard from jsDelivr and Commissioner/JetBrains Mono from Google Fonts.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
  "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
  "img-src 'self' data: https: blob:",
  "media-src 'self' https: blob:",
  // File Viewer renderers fetch their worker/WASM assets from the same origin and run workers
  // from blob: URLs; a PDF may be opened from a blob: URL on the viewer-test page.
  "connect-src 'self' blob:",
  "worker-src 'self' blob: data:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Attach the security headers to a response without touching its body or status. */
export function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
  // L4: every response says it must not be sniffed into a different content type, so a
  // mislabelled upload can never be executed as HTML/JS by a browser.
  if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
