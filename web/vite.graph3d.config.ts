import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// The 3D graph's own build.
//
// `3d-force-graph` + three.js are a large parse, and this box allows about 2GB of anonymous memory
// per process — the app build already sits at that edge with mermaid and the office renderers, and
// adding three.js pushed it over. So the stage is compiled on its own into
// `public/graph3d/braidlog-graph3d.js`, which the app build copies into `dist-web/graph3d/` and the
// browser fetches only when a 3D picture is chosen. This is the same arrangement as the document
// viewer (`vite.viewer.config.ts`), with one difference: the stage is plain DOM, no React, so the
// bundle has nothing to share with the page (see `src/graph3d/mount.ts`).
//
// Output to `public/` on purpose: `vite dev` serves it at the same URL the app asks for, and the
// app build copies it. `web/public/graph3d/` is gitignored — `npm run build:graph3d` recreates it.
export default defineConfig({
  // The stage is built INTO the app's public directory, so the app build copies it and `vite dev`
  // serves it. That means this build must not treat `public/` as its own publicDir (vite would copy
  // the icons and the service worker into `public/graph3d/`).
  publicDir: false,
  resolve: {
    alias: [
      // three-render-objects imports three's WebGPU renderer at module top, for a mode this graph
      // never uses. It is 3.7MB of source; see src/lib/three-webgpu-stub.ts.
      {
        find: /^three\/webgpu$/,
        replacement: fileURLToPath(new URL("./src/lib/three-webgpu-stub.ts", import.meta.url)),
      },
    ],
  },
  build: {
    outDir: "public/graph3d",
    emptyOutDir: true,
    sourcemap: false,
    // One chunk: the whole stage is fetched or none of it.
    reportCompressedSize: false,
    lib: {
      entry: "src/graph3d/mount.ts",
      formats: ["es"],
      fileName: () => "braidlog-graph3d.js",
    },
  },
});
