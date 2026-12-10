/**
 * The 3D graph's public contract.
 *
 * The implementation (`./mount.ts`) is compiled as its own bundle — `/graph3d/braidlog-graph3d.js`
 * — because three.js and force-graph are a large parse for one production build, and because the
 * notes list must never carry them. This file holds only types, so the React wrapper and the
 * bundle agree on the same shape without the app importing either one.
 */

export type Graph3DMode = "text" | "neon" | "focus";

export interface Graph3DNode {
  id: string;
  title: string;
  folder: string;
  /** How many visible links touch this note — the size of the node. */
  degree: number;
  /** `true` when the last writer was an agent. */
  agent: boolean;
  /**
   * Where the note sits, in the flat view's own layout coordinates. The stage pins nodes there
   * instead of running its own simulation: the same arrangement as "2D flat", lifted into space,
   * which is what makes the two pictures agree and what makes the labels a predictable size.
   */
  x?: number;
  y?: number;
  z?: number;
}

export interface Graph3DLink {
  source: string;
  target: string;
  rel: string;
  /** A temporal edge that has already ended. */
  ended: boolean;
}

export interface Graph3DColors {
  surface: string;
  border: string;
  muted: string;
  text: string;
  accent: string;
  agent: string;
}

export interface MountOptions {
  nodes: Graph3DNode[];
  links: Graph3DLink[];
  mode: Graph3DMode;
  colors: Graph3DColors;
  onOpenNote: (id: string) => void;
  /** WebGL is missing or three.js could not start — the graph screen falls back to its canvas. */
  onUnavailable: () => void;
}

export interface Graph3DController {
  update: (nodes: Graph3DNode[], links: Graph3DLink[]) => void;
  setMode: (mode: Graph3DMode, colors: Graph3DColors) => void;
  /** Frame the whole graph — the control bar's "fit to screen". */
  fit: () => void;
  /** Dispose the renderer, the simulation and the canvas. */
  destroy: () => void;
}

/** What the bundle exports. */
export interface Graph3DModule {
  mountGraph3D: (host: HTMLElement, options: MountOptions) => Graph3DController | null;
}

/** The handle `lib/graph-view.tsx` holds to call `fit()` on the stage. */
export interface Graph3DHandle {
  fit: () => void;
}
