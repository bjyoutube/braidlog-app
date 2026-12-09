/**
 * Which attachment kinds the in-browser viewer can open (C1). Kept in its own tiny module so the
 * markdown renderer can recognise a document link without importing the office viewer bundle.
 */
export const PREVIEWABLE_EXTENSIONS = ["pdf", "docx", "xlsx", "pptx", "hwpx", "hwp", "ofd", "csv", "txt", "md", "json"] as const;

const PREVIEWABLE = new Set<string>(PREVIEWABLE_EXTENSIONS);

export function documentExtension(url: string): string {
  const path = url.split(/[?#]/)[0] ?? "";
  return path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
}

export function isPreviewableDocument(url: string): boolean {
  return PREVIEWABLE.has(documentExtension(url));
}
