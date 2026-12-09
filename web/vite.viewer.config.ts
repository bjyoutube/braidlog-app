import { defineConfig } from "vite";
import { fileViewerRenderers } from "@file-viewer/vite-plugin";

// Viewer-only build. The office renderer graph (pdf.js + docx + xlsx + pptx + Hangul WASM) does
// not fit in the memory this box allows next to the whole app, so it is compiled as its own
// library bundle and loaded on demand at runtime (`/viewer/braidlog-viewer.js`). React is
// external and read from the page's own module URLs by the loader.
export default defineConfig({
  // Some renderer dependencies still read `process.env` / `global` (pdf.js and the docx
  // preview do); in a browser build they must be compile-time constants.
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    "process.env": "{}",
    global: "globalThis",
  },
  plugins: [
    fileViewerRenderers({
      formats: ["pdf", "docx", "xlsx", "pptx", "hwp", "hwpx", "ofd"],
      copyAssets: true,
      inject: false,
    }),
  ],
  build: {
    outDir: "../dist-web/viewer",
    emptyOutDir: true,
    sourcemap: false,
    lib: {
      entry: "src/viewer-entry.tsx",
      formats: ["es"],
      fileName: () => "braidlog-viewer.js",
    },
    rollupOptions: {
      // React is bundled with the viewer on purpose: the page has no import map, so a bare
      // `react/jsx-runtime` specifier could never resolve. A second copy of React inside this
      // overlay is harmless — it renders its own root.
      maxParallelFileOps: 2,
    },
  },
});
