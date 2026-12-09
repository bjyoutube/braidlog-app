/**
 * Pure helpers behind the attachment image compressor (no DOM access, so the contract
 * tests can import them under Node). `image-compress.ts` adds the canvas work.
 */

export const MAX_EDGE = 1280;
export const QUALITY = 0.82;
/** Below this size a canvas round trip costs more quality than it saves bytes. */
export const SKIP_UNDER_BYTES = 100 * 1024;
const SKIP_TYPES = new Set(["image/gif", "image/svg+xml", "image/webp", "image/avif"]);

/** Only photos/screenshots that are big enough, and never the already-efficient formats. */
export function shouldCompressImage(file: { type?: string; size?: number }, keepOriginal = false): boolean {
  if (keepOriginal) return false;
  const type = (file.type ?? "").toLowerCase();
  if (!type.startsWith("image/")) return false;
  if (SKIP_TYPES.has(type)) return false;
  return Number(file.size ?? 0) >= SKIP_UNDER_BYTES;
}

/** Scale `width × height` so the longest edge is at most `maxEdge` (never upscales). */
export function fitDimensions(width: number, height: number, maxEdge = MAX_EDGE): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width: Math.round(width), height: Math.round(height) };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Human byte size: `844 B`, `140 KB`, `2.4 MB`. */
export function formatBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) {
    const kb = n / 1024;
    return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  const mb = n / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** `photo.png` -> `photo.webp` (the extension the browser will actually see). */
export function compressedName(name: string): string {
  const base = (name || "image").split(/[\\/]/).pop() ?? "image";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${stem || "image"}.webp`;
}
