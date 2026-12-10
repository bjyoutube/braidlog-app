/**
 * The 3D graph — one picture of the same data in three flavours.
 *
 *   text  — every note is its own 3D title (three-spritetext), coloured by folder or by agent,
 *           sized by how many links it has.
 *   neon  — dark stage, glowing nodes and links through an UnrealBloomPass.
 *   focus — hovering a note lights its one-hop neighbourhood and dims the rest, with particles
 *           running along each link to show direction.
 *
 * Two hard constraints shaped this file:
 *
 * 1. It has no React in it. The bundle is built separately (`vite.graph3d.config.ts`) so the app's
 *    production build never parses three.js, and the browser only downloads it when a 3D picture is
 *    chosen. A second copy of React inside such a bundle would break hooks, so the interface is
 *    plain DOM: `mountGraph3D(host, options)` returns an object the wrapper drives.
 *
 * 2. One renderer lives for the whole mount. Switching between the three pictures re-styles the
 *    same instance instead of tearing it down, so the camera the reader set is kept and the browser
 *    never accumulates WebGL contexts. `destroy()` (the wrapper calls it on unmount) runs
 *    `_destructor()`, which disposes the renderer, the simulation and the canvas it appended.
 */

import ForceGraph3D, { type ForceGraph3DInstance } from "3d-force-graph";
import SpriteText from "three-spritetext";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { Vector2 } from "three";
import type {
  Graph3DColors,
  Graph3DController,
  Graph3DLink,
  Graph3DMode,
  Graph3DNode,
  MountOptions,
} from "./types";

type Node = Graph3DNode;
type Link = Graph3DLink;

/** Folder → colour. A note's folder is its home; a stable hash keeps the colour across reloads. */
const FOLDER_PALETTE = [
  "#6366f1",
  "#0ea5e9",
  "#14b8a6",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#22c55e",
  "#ef4444",
  "#0891b2",
  "#a16207",
];

function folderColor(folder: string): string {
  let hash = 0;
  const key = folder || "~none";
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return FOLDER_PALETTE[hash % FOLDER_PALETTE.length];
}

function truncate(title: string, max = 16): string {
  return title.length > max ? `${title.slice(0, max - 1)}…` : title;
}

/**
 * The stage renders through an EffectComposer whose last pass converts linear light to the screen's
 * sRGB (OutputPass). A clear colour set on the renderer is written into that linear buffer as-is,
 * so a CSS colour given to `backgroundColor()` would come out washed towards white. This hands it
 * the linear triple instead, and OutputPass turns it back into exactly the colour the app theme
 * asked for.
 */
function linearBackground(hex: string): string {
  const value = hex.replace("#", "").trim();
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  const channels = [0, 2, 4].map((offset) => {
    const srgb = Number.parseInt(full.slice(offset, offset + 2), 16) / 255;
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    return Math.round(linear * 255);
  });
  return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
}

/** A WebGL context we can hand to three.js, checked on a throwaway canvas so a failure never
 *  leaves a half-configured renderer behind. */
function webglAvailable(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const probe = document.createElement("canvas");
    return Boolean(probe.getContext("webgl2") ?? probe.getContext("webgl"));
  } catch {
    return false;
  }
}

function idOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) return String((value as { id: unknown }).id);
  return String(value ?? "");
}

export function mountGraph3D(host: HTMLElement, options: MountOptions): Graph3DController | null {
  if (!webglAvailable()) {
    options.onUnavailable();
    return null;
  }

  let graph: ForceGraph3DInstance<Node, Link>;
  try {
    // The constructor is typed with the default `NodeObject`; our nodes are that plus a few
    // read-only fields, so the cast keeps the accessors below in our own type.
    graph = new ForceGraph3D(host, { controlType: "orbit" }) as unknown as ForceGraph3DInstance<Node, Link>;
  } catch {
    options.onUnavailable();
    return null;
  }

  const live: { mode: Graph3DMode; colors: Graph3DColors; focus: string | null } = {
    mode: options.mode,
    colors: options.colors,
    focus: null,
  };
  let adjacency = new Map<string, Set<string>>();
  let bloom: UnrealBloomPass | null = null;
  let fitPending = false;
  let fitTimer: ReturnType<typeof setTimeout> | null = null;
  // The auto-frame is a courtesy for the first look; once the reader drags or scrolls, the camera
  // is theirs and nothing moves it again.
  let touched = false;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const openNote = options.onOpenNote;

  const size = () => {
    const box = host.getBoundingClientRect();
    return { width: Math.max(120, Math.floor(box.width)), height: Math.max(120, Math.floor(box.height)) };
  };

  // Framing needs a real viewport: a fit taken while the pane is still 0×0 (the phone layout settles
  // a frame later) computes a camera for a viewport that never existed, which is how the mobile
  // picture ended up a speck in the corner.
  const safeFit = (duration = 500) => {
    const box = host.getBoundingClientRect();
    if (box.width < 200 || box.height < 200) return;
    graph.zoomToFit(duration, 60);
  };

  const restyle = () => {
    const { mode, colors, focus } = live;
    const neighbors = focus ? adjacency.get(focus) : null;
    const dimmed = (id: string) => Boolean(focus) && id !== focus && !neighbors?.has(id);

    if (mode === "neon") {
      graph
        .backgroundColor(linearBackground("#04060d"))
        .nodeColor((node) => (node.agent ? "#67e8f9" : folderColor(node.folder)))
        .linkColor(() => "#4c6ef5")
        .nodeOpacity(1)
        .linkOpacity(0.8)
        .linkWidth(1.3)
        .linkDirectionalParticles(0);
      if (!bloom) {
        const pass = new UnrealBloomPass(new Vector2(1, 1), 1.5, 0.85, 0.12);
        // The composer renders the scene into a linear buffer; OutputPass (always last) converts it
        // back to the screen's colour space, so bloom sits just before it.
        graph.postProcessingComposer().insertPass(pass, Math.max(1, graph.postProcessingComposer().passes.length - 1));
        const { width, height } = size();
        pass.setSize(width, height);
        bloom = pass;
      }
      return;
    }

    if (bloom) {
      graph.postProcessingComposer().removePass(bloom);
      bloom = null;
    }

    if (mode === "focus") {
      graph
        .backgroundColor(linearBackground("#070a12"))
        .nodeColor((node) => (dimmed(node.id) ? "#1f2634" : node.agent ? "#67e8f9" : folderColor(node.folder)))
        .linkColor((link) => {
          const a = idOf(link.source);
          const b = idOf(link.target);
          return !focus || a === focus || b === focus ? "#4f8cff" : "#161c28";
        })
        .nodeOpacity(1)
        .linkOpacity(0.9)
        .linkWidth((link) => (focus && (idOf(link.source) === focus || idOf(link.target) === focus) ? 1.6 : 0.6))
        .linkDirectionalParticles(3)
        .linkDirectionalParticleWidth(1.4)
        .linkDirectionalParticleColor(() => "#9ad3ff");
      return;
    }

    // text — the note's own title is the node, so the colour lives in the sprite.
    graph
      .backgroundColor(linearBackground(colors.surface))
      .nodeColor((node) => (node.agent ? colors.agent : folderColor(node.folder)))
      .linkColor(() => colors.border)
      .nodeOpacity(1)
      .linkOpacity(0.5)
      .linkWidth(0.5)
      .linkDirectionalParticles(0);
  };

  const initial = size();
  // Which picture is on, read at call time: the accessor itself is created once and re-applied
  // (as a fresh function) when the picture changes, which is what rebuilds the objects.
  const spriteFor = (node: Node) => {
    if (live.mode !== "text") return null as unknown as SpriteText;
    // Labels are the nodes. Their height is in the same units as the layout the app hands over
    // (canvas pixels of the flat view), so a fitted camera shows them at about that size, and the
    // phone gets shorter titles rather than a smear.
    const maxChars = host.getBoundingClientRect().width < 480 ? 11 : 16;
    const sprite = new SpriteText(truncate(node.title, maxChars), 16, node.agent ? live.colors.agent : folderColor(node.folder));
    sprite.fontFace = "Pretendard, system-ui, sans-serif";
    sprite.fontWeight = "600";
    sprite.padding = 0.35;
    sprite.borderRadius = 0.5;
    sprite.material.depthWrite = false;
    sprite.material.transparent = true;
    return sprite;
  };

  graph
    .width(initial.width)
    .height(initial.height)
    .showNavInfo(false)
    .nodeId("id")
    // A drag is a camera rotation, not a grab: notes stay where the simulation puts them, and
    // three-render-objects only fires a click when the pointer did not travel.
    .enableNodeDrag(false)
    .nodeResolution(12)
    .nodeRelSize(2.6)
    .nodeVal((node) => 1 + node.degree * 0.9)
    .nodeLabel((node) => node.title)
    .nodeThreeObject(spriteFor)
    .onNodeClick((node) => openNote(String(node.id)))
    .onNodeHover((node) => {
      const next = node ? String(node.id) : null;
      if (live.focus === next) return;
      live.focus = next;
      restyle();
    })
    .onEngineStop(() => {
      if (!fitPending) return;
      fitPending = false;
      safeFit(600);
    });
  // The composer always ends with the colour-space conversion, with or without bloom.
  graph.postProcessingComposer().addPass(new OutputPass());

  const applyData = (nodes: Graph3DNode[], links: Graph3DLink[]) => {
    const next = new Map<string, Set<string>>();
    for (const link of links) {
      const a = String(link.source);
      const b = String(link.target);
      if (!next.has(a)) next.set(a, new Set());
      if (!next.has(b)) next.set(b, new Set());
      next.get(a)!.add(b);
      next.get(b)!.add(a);
    }
    adjacency = next;
    live.focus = null;
    fitPending = true;
    // Copies: three-forcegraph writes positions and velocities into the objects it is given.
    // Pinned when the caller supplies positions (the app always does): no simulation, no drift,
    // and the same arrangement the flat picture draws.
    const pinned = nodes.every((node) => typeof node.x === "number" && typeof node.y === "number");
    graph.cooldownTicks(pinned ? 0 : 240);
    graph.graphData({
      nodes: nodes.map((node) =>
        pinned
          ? { ...node, fx: node.x, fy: node.y, fz: node.z ?? 0 }
          : { ...node },
      ),
      links: links.map((link) => ({ source: link.source, target: link.target, rel: link.rel, ended: link.ended })),
    });
    restyle();
    // The engine's "stop" is the natural moment to frame the picture, but a short-settling graph
    // can finish before the stop event is worth waiting for; this is the backstop.
    if (fitTimer) clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      fitPending = false;
      if (!touched) safeFit(500);
      // The layout is still relaxing; frame it once more when it has.
      fitTimer = setTimeout(() => {
        if (!touched) safeFit(400);
      }, 1700);
    }, 800);
  };

  applyData(options.nodes, options.links);

  // Only the positionless fallback simulates; give it a compact arrangement.
  const charge = graph.d3Force("charge") as { strength?: (value: number) => unknown } | undefined;
  charge?.strength?.(-22);
  const linkForce = graph.d3Force("link") as { distance?: (value: number) => unknown } | undefined;
  linkForce?.distance?.(18);

  const onPointer = () => {
    touched = true;
  };
  host.addEventListener("pointerdown", onPointer, { passive: true });
  host.addEventListener("wheel", onPointer, { passive: true });

  const observer = new ResizeObserver(() => {
    const { width, height } = size();
    graph.width(width).height(height);
    bloom?.setSize(width, height);
    // A pane that only now got its real size gets a frame; the reader's own camera is left alone.
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!touched) safeFit(300);
    }, 300);
  });
  observer.observe(host);

  return {
    update: applyData,
    setMode: (mode, colors) => {
      live.mode = mode;
      live.colors = colors;
      if (mode !== "text") live.focus = null;
      // A fresh accessor (not the same function identity) is what makes three-forcegraph rebuild
      // the node objects: titles when going into text, plain spheres when leaving it — and titles
      // in the new colours when the app's theme changes under a text picture.
      graph.nodeThreeObject((node) => spriteFor(node));
      restyle();
    },
    fit: () => safeFit(600),
    destroy: () => {
      observer.disconnect();
      host.removeEventListener("pointerdown", onPointer);
      host.removeEventListener("wheel", onPointer);
      if (fitTimer) clearTimeout(fitTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      graph._destructor();
      // three-render-objects leaves its canvas and a tooltip node in the container.
      host.replaceChildren();
    },
  };
}

export default mountGraph3D;
