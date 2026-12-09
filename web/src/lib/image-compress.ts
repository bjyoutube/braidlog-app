/**
 * Client-side image compression for note attachments.
 *
 * A phone screenshot or camera photo is often 2–5 MB, which is slow to upload and slow to
 * render later. Before an image is uploaded it is resized so its longest edge is at most
 * `MAX_EDGE` and re-encoded as WebP at `QUALITY`. Formats that are already efficient
 * (WebP/AVIF), animated (GIF) or vector (SVG) are left untouched, as is anything small
 * enough not to matter. The decision helpers live in `image-compress-core.ts` so they can
 * be tested under Node without a canvas.
 */

import { compressedName, fitDimensions, MAX_EDGE, QUALITY, shouldCompressImage } from "./image-compress-core";

export { compressedName, fitDimensions, formatBytes, MAX_EDGE, QUALITY, shouldCompressImage } from "./image-compress-core";

export interface CompressOptions {
  maxEdge?: number;
  quality?: number;
  /** User override: upload the original bytes even when compression would help. */
  keepOriginal?: boolean;
}

export interface CompressResult {
  blob: Blob;
  /** True when the returned blob is a re-encoded WebP, false when the original is returned. */
  compressed: boolean;
  originalBytes: number;
  bytes: number;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  name: string;
  type: string;
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image_decode_failed"));
    };
    img.src = url;
  });
}

function canvasToWebp(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => resolve(blob), "image/webp", quality);
  });
}

/**
 * Compress an image file for upload. Anything that cannot be decoded (or whose browser lacks
 * WebP encoding) comes back as the original blob with `compressed: false`, so a failed
 * optimisation never blocks the attachment.
 */
export async function compressImage(file: File, options: CompressOptions = {}): Promise<CompressResult> {
  const maxEdge = options.maxEdge ?? MAX_EDGE;
  const quality = options.quality ?? QUALITY;
  const fallback = (): CompressResult => ({
    blob: file,
    compressed: false,
    originalBytes: file.size,
    bytes: file.size,
    width: 0,
    height: 0,
    originalWidth: 0,
    originalHeight: 0,
    name: file.name,
    type: file.type,
  });
  if (!shouldCompressImage(file, options.keepOriginal)) return fallback();
  try {
    const img = await loadImage(file);
    const target = fitDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, maxEdge);
    if (!target.width || !target.height) return fallback();
    const canvas = document.createElement("canvas");
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return fallback();
    ctx.drawImage(img, 0, 0, target.width, target.height);
    const blob = await canvasToWebp(canvas, quality);
    // A WebP that is not actually smaller keeps the original (and its exact quality).
    if (!blob || blob.size >= file.size) return fallback();
    return {
      blob,
      compressed: true,
      originalBytes: file.size,
      bytes: blob.size,
      width: target.width,
      height: target.height,
      originalWidth: img.naturalWidth || img.width,
      originalHeight: img.naturalHeight || img.height,
      name: compressedName(file.name),
      type: "image/webp",
    };
  } catch {
    return fallback();
  }
}
