const FONT_STYLESHEETS: ReadonlyArray<{ href: string; crossOrigin?: string }> = [
  {
    href: "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css",
    crossOrigin: "anonymous",
  },
  {
    href: "https://fonts.googleapis.com/css2?family=Commissioner:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap",
  },
];

let loaded = false;

function appendFontLinks(): void {
  if (typeof document === "undefined" || !document.head) return;
  const existingHrefs = new Set<string>();
  for (const el of document.querySelectorAll<HTMLLinkElement>("link[href]")) {
    const raw = el.getAttribute("href");
    if (raw) existingHrefs.add(raw);
    if (el.href) existingHrefs.add(el.href);
  }
  for (const sheet of FONT_STYLESHEETS) {
    if (existingHrefs.has(sheet.href)) continue;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = sheet.href;
    if (sheet.crossOrigin) link.crossOrigin = sheet.crossOrigin;
    document.head.appendChild(link);
  }
}

export function loadFontsAfterPaint(): void {
  if (typeof document === "undefined" || loaded) return;
  loaded = true;

  const scheduleIdle = () => {
    if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(appendFontLinks, { timeout: 1500 });
    } else {
      globalThis.setTimeout(appendFontLinks, 300);
    }
  };

  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => scheduleIdle());
  } else {
    scheduleIdle();
  }
}
