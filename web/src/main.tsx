import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./themes.css";
import { App } from "./App";
import { loadFontsAfterPaint } from "./lib/fonts";

declare const __BRAIDLOG_BUILD__: string;

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const version = typeof __BRAIDLOG_BUILD__ === "string" ? __BRAIDLOG_BUILD__ : "";
    navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(version)}`).catch(() => {});
  });
}

loadFontsAfterPaint();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
