/**
 * M5: markdown is untrusted input (agents and imports write it), so a link or image target is
 * only allowed to become a live URL when it is http(s) — plus `mailto:` for links — or a
 * same-origin relative target. `javascript:`, `data:`, `vbscript:` and friends are rejected and
 * rendered as plain text by the markdown view instead.
 *
 * L4: a protocol-relative target (`//evil.example/x`) or a backslash form the browser
 * normalises into one (`/\evil.example/x`, `\\evil.example/x`) is never a same-origin path —
 * it silently borrows the page's scheme and points at a third party, so it is refused too.
 */
export function isSafeUrl(raw: string, opts?: { mailto?: boolean }): boolean {
  const value = raw.trim();
  if (!value) return false;
  // Browsers ignore control characters and whitespace inside a scheme (`java\tscript:`), so
  // validate the compacted form and treat everything after the first colon as the scheme.
  const compact = value.replace(/[\u0000-\u0020\u007f\u00a0]+/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (scheme) {
    const name = scheme[1].toLowerCase();
    if (name === "http" || name === "https") return true;
    return Boolean(opts?.mailto) && name === "mailto";
  }
  // Network-path reference: `//host/x` or its backslash twin. Not same-origin, so not allowed.
  if (compact.startsWith("//") || compact.startsWith("/\\") || compact.startsWith("\\\\")) return false;
  if (compact.startsWith("\\")) return false;
  // No scheme: same-document (`#x`), absolute path (`/x`) or a relative path.
  return /^(?:\/|#|\?|\.)/.test(compact) || /^[\w%\-.~]+(?:[/?#][^\s]*)?$/.test(compact);
}
