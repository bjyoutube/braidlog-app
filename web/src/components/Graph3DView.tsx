/**
 * The React edge of the 3D graph.
 *
 * The stage itself (`graph3d/mount.ts`) is compiled as its own bundle, `/graph3d/braidlog-graph3d.js`,
 * and fetched here, at the moment a 3D picture is chosen. That is not only about the network: the
 * app's production build on the 2GB-of-anonymous-memory box this project is built on cannot parse
 * three.js alongside mermaid and the office renderers in one rollup run, so the stage keeps its own
 * build (`vite.graph3d.config.ts`) — the same arrangement the document viewer uses. The notes list
 * and the detail screen carry nothing of it.
 *
 * This wrapper therefore imports only types; it owns the mount lifetime (one mount per screen, one
 * `destroy()` when the reader leaves), pushes new data and a new picture into the controller as
 * props change, and hands `fit()` up to the control bar's button.
 *
 * `web/public/graph3d/` is a build output (gitignored), fetched with the build id as a query so a
 * deploy is never served the previous stage. `npm run dev` needs
 * `npm run build:graph3d` once; without it the stage fails to arrive and the screen falls back to
 * its flat canvas with a note, which is also what a browser without WebGL gets.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type {
  Graph3DColors,
  Graph3DController,
  Graph3DHandle,
  Graph3DLink,
  Graph3DModule,
  Graph3DMode,
  Graph3DNode,
} from "../graph3d/types";

declare const __BRAIDLOG_BUILD__: string;
// The build id in the query is what keeps a release from being served the previous stage: the
// file name itself cannot be content-hashed, because the app has to be able to name it.
const STAGE_BUILD = typeof __BRAIDLOG_BUILD__ === "string" ? __BRAIDLOG_BUILD__ : "";
const STAGE_URL = `/graph3d/braidlog-graph3d.js${STAGE_BUILD ? `?v=${encodeURIComponent(STAGE_BUILD)}` : ""}`;
let stagePromise: Promise<Graph3DModule> | null = null;

function loadStage(): Promise<Graph3DModule> {
  if (!stagePromise) {
    stagePromise = import(/* @vite-ignore */ STAGE_URL).then((module) => module as Graph3DModule);
    // A failed fetch is not remembered: the next visit may be after a deploy that fixed it.
    stagePromise.catch(() => {
      stagePromise = null;
    });
  }
  return stagePromise;
}

export const Graph3DView = forwardRef<
  Graph3DHandle,
  {
    nodes: Graph3DNode[];
    links: Graph3DLink[];
    mode: Graph3DMode;
    colors: Graph3DColors;
    onUnavailable: () => void;
    onOpenNote: (id: string) => void;
    /** Shown over the empty stage while its bundle travels. */
    loadingLabel: string;
  }
>(function Graph3DView({ nodes, links, mode, colors, onUnavailable, onOpenNote, loadingLabel }, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<Graph3DController | null>(null);
  const [ready, setReady] = useState(false);
  // The mount effect runs once; the callbacks it registers must still be the current ones.
  const latest = useRef({ nodes, links, mode, colors, onUnavailable, onOpenNote });
  latest.current = { nodes, links, mode, colors, onUnavailable, onOpenNote };

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    let controller: Graph3DController | null = null;

    void loadStage()
      .then((module) => {
        if (cancelled) return;
        const { nodes: initialNodes, links: initialLinks, mode: initialMode, colors: initialColors } = latest.current;
        controller = module.mountGraph3D(host, {
          nodes: initialNodes,
          links: initialLinks,
          mode: initialMode,
          colors: initialColors,
          onOpenNote: (id) => latest.current.onOpenNote(id),
          onUnavailable: () => latest.current.onUnavailable(),
        });
        controllerRef.current = controller;
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        // The fallback is the picture now; leaving the label up would hide its reason.
        setReady(true);
        latest.current.onUnavailable();
      });

    return () => {
      cancelled = true;
      controllerRef.current = null;
      controller?.destroy();
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.update(nodes, links);
  }, [nodes, links]);

  useEffect(() => {
    controllerRef.current?.setMode(mode, colors);
  }, [mode, colors]);

  useImperativeHandle(ref, () => ({ fit: () => controllerRef.current?.fit() }), []);

  return (
    <>
      <div ref={hostRef} className="size-full touch-none" data-testid="graph-canvas-3d" />
      {!ready && (
        <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs" style={{ color: "var(--muted)" }}>
          {loadingLabel}
        </p>
      )}
    </>
  );
});

export default Graph3DView;
