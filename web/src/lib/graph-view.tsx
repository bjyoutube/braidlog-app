import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, FolderTree, Maximize2, Minus, Plus, RefreshCw, Tags } from "lucide-react";
import { layoutGraph, layoutGrouped, type Point } from "./graph-layout";
import { actorKind } from "./actor";
import { GraphThemeMenu, type GraphThemeId } from "../components/GraphThemeMenu";
import { Graph3DView } from "../components/Graph3DView";
import type { Graph3DHandle } from "../graph3d/types";

/**
 * B2: the real graph view.
 *
 * The API has stored `wikilink` and temporal edges for a while; this screen draws them. A note is
 * a node (colour = who last wrote it), a `wikilink` edge is solid, every other relation (the
 * temporal graph written by `POST /graph/sync`) is dashed, and an edge that has already ended is
 * only drawn when the temporal layer is switched on.
 *
 * Two renderers live behind the picture menu. The flat one is this file's own canvas (no WebGL, no
 * library): 400 nodes and a few thousand edges stay smooth on a phone. The 3D one is a stage built
 * as its own bundle (`graph3d/`, `vite.graph3d.config.ts`) and fetched only when a 3D picture is
 * chosen — the notes list and the detail screen never carry three.js, and neither does this build.
 * It is also the automatic fallback when WebGL is missing.
 */

interface GraphNode {
  id: string;
  title: string;
  status: string;
  folder: string;
  pinned: number;
  version: number;
  last_actor: string;
  actor_kind?: string;
  updated_at: string;
  tags?: string[];
}

interface GraphEdge {
  id: string;
  src_id: string;
  rel: string;
  dst_id: string;
  cardinality?: string;
  valid_from?: string | null;
  valid_until?: string | null;
  superseded_by?: string | null;
}

interface GraphPayload {
  ok: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated?: boolean;
  history?: boolean;
}

type Filter = "all" | "wikilink" | "temporal";

const EDGE_COLORS = { wikilink: "accent", temporal: "muted" } as const;

/** -1..1 from a note id, so a note keeps its depth across redraws without a simulated z. */
function depthFor(id: string, height: number): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  const unit = (hash % 1000) / 1000;
  return (unit * 2 - 1) * height * 0.16;
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export function GraphView({
  token,
  locale,
  labels,
  onOpenNote,
  onBack,
  themeId,
}: {
  token: string;
  locale: string;
  labels: {
    title: string;
    subtitle: string;
    all: string;
    wikilink: string;
    temporal: string;
    empty: string;
    hint: string;
    refresh: string;
    truncated: string;
    history: string;
    loading: string;
    error: string;
    zoomIn: string;
    zoomOut: string;
    reset: string;
    nodesList: string;
    noEdgesTitle: string;
    noEdgesBody: string;
    backToList: string;
    groupFolder: string;
    groupTag: string;
    ungrouped: string;
    theme: string;
    themeText: string;
    themeNeon: string;
    themeFocus: string;
    themeFlat: string;
    fit: string;
    hint3d: string;
    loading3d: string;
    webglFailed: string;
  };
  onOpenNote: (id: string) => void;
  /** Leaving the graph screen (the empty-edge banner offers it) — a real button, not a hint. */
  onBack?: () => void;
  /** The app's colour theme; the 3D stage reads its surfaces again when it changes. */
  themeId?: string;
}) {
  const [data, setData] = useState<GraphPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [history, setHistory] = useState(false);
  // With no edges there is nothing to relax: a labelled folder/tag band is the useful picture.
  const [groupBy, setGroupBy] = useState<"none" | "folder" | "tag">("none");
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 800, height: 560 });
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  // The picture: the three 3D stages are the default (the titles-as-nodes view reads best with
  // no edges), and "flat" is the canvas below plus the automatic fallback when WebGL is missing.
  const [theme, setTheme] = useState<GraphThemeId>("text");
  const [webglNote, setWebglNote] = useState(false);
  const graph3dRef = useRef<Graph3DHandle | null>(null);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number; moved: boolean } | null>(null);
  // Two-finger pinch: the pointer positions in viewport coordinates, and the scale at its start.
  const pinchRef = useRef<{ ids: [number, number]; dist: number; k: number; cx: number; cy: number } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());

  // Every load carries a generation: a slow answer for "history off" must not replace the
  // payload the reader asked for a moment later ("history on"), and an unmount stops the writes.
  const loadReqRef = useRef(0);
  const load = useCallback(async () => {
    const reqId = ++loadReqRef.current;
    setLoading(true);
    setError(false);
    try {
      const params = new URLSearchParams({ limit: "400", edge_limit: "3000" });
      if (history) params.set("history", "1");
      const res = await fetch(`/api/v1/graph?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (loadReqRef.current !== reqId) return;
      if (!res.ok) {
        setError(true);
        return;
      }
      const payload = (await res.json()) as GraphPayload;
      if (loadReqRef.current !== reqId) return;
      setData(payload);
    } catch {
      if (loadReqRef.current === reqId) setError(true);
    } finally {
      if (loadReqRef.current === reqId) setLoading(false);
    }
  }, [history, token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setSize({ width: Math.max(260, Math.floor(rect.width)), height: Math.max(300, Math.floor(rect.height)) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const nodes = data?.nodes ?? [];
  const present = useMemo(() => new Set(nodes.map((node) => node.id)), [nodes]);
  // An edge counts only when it can actually be drawn: both of its notes are in the payload and
  // it is not a note linking to itself. The header used to count hidden/missing ends and every
  // historical edge, so "73 nodes · 7 links" disagreed with the picture.
  const visibleEdges = useMemo(
    () =>
      (data?.edges ?? []).filter((edge) => {
        if (filter === "wikilink" && edge.rel !== "wikilink") return false;
        if (filter === "temporal" && edge.rel === "wikilink") return false;
        if (edge.src_id === edge.dst_id) return false;
        return present.has(edge.src_id) && present.has(edge.dst_id);
      }),
    [data, filter, present],
  );
  const degree = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of visibleEdges) {
      map.set(edge.src_id, (map.get(edge.src_id) ?? 0) + 1);
      map.set(edge.dst_id, (map.get(edge.dst_id) ?? 0) + 1);
    }
    return map;
  }, [visibleEdges]);

  // Read once per app theme: `data-theme` swaps the CSS variables under us, and a 3D stage drawn
  // with the old surface would sit as a bright rectangle in a dark room.
  const colors3d = useMemo(
    () => ({
      surface: cssVar("--surface", "#ffffff"),
      border: cssVar("--border", "#e2e8f0"),
      muted: cssVar("--muted", "#64748b"),
      text: cssVar("--text", "#111827"),
      accent: cssVar("--accent", "#4f46e5"),
      agent: "#0ea5e9",
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [themeId],
  );
  const fallBackToFlat = useCallback(() => {
    setTheme("flat");
    setWebglNote(true);
  }, []);

  // The layout is O(n²) per relaxation pass; recomputing it for every pixel a resize reports made
  // a phone drop frames. Bucketing the canvas to ~160px keeps it stable while the pane moves.
  const layoutBucket = `${Math.round(size.width / 160)}x${Math.round(size.height / 160)}`;
  const layoutSizeRef = useRef({ width: size.width, height: size.height });
  layoutSizeRef.current = { width: size.width, height: size.height };
  const grouped = useMemo(() => {
    if (groupBy === "none") return null;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return layoutGrouped(
      nodes,
      (id) => {
        const node = byId.get(id);
        if (!node) return "";
        if (groupBy === "folder") return node.folder || "";
        return (node.tags ?? [])[0] || "";
      },
      layoutSizeRef.current.width,
      layoutSizeRef.current.height,
      labels.ungrouped,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupBy, nodes, layoutBucket, labels.ungrouped]);
  const positions = useMemo(
    () =>
      grouped?.positions ??
      layoutGraph(nodes, visibleEdges, layoutSizeRef.current.width, layoutSizeRef.current.height, 150),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, visibleEdges, layoutBucket, grouped],
  );

  // The 3D stage draws the flat view's own arrangement, lifted: same x/y, a deterministic depth
  // that depends only on the note's id. Pinned positions mean no second simulation, the two
  // pictures agree, and a label's size is predictable instead of whatever the force layout did.
  const nodes3d = useMemo(
    () =>
      nodes.map((node) => {
        const point = positions.get(node.id);
        return {
          id: node.id,
          title: node.title,
          folder: node.folder || "",
          degree: degree.get(node.id) ?? 0,
          agent: actorKind(node.last_actor, node.actor_kind) === "agent",
          x: point?.x ?? 0,
          y: point?.y ?? 0,
          z: depthFor(node.id, size.height),
        };
      }),
    [nodes, degree, positions, size.height],
  );
  const links3d = useMemo(
    () =>
      visibleEdges.map((edge) => ({
        source: edge.src_id,
        target: edge.dst_id,
        rel: edge.rel,
        ended: Boolean(edge.valid_until && Date.parse(edge.valid_until) <= Date.now()),
      })),
    [visibleEdges],
  );

  // Open on the content, not on a mostly empty canvas. `positions` is memoised on the payload and
  // the measured size, so its identity changing *is* "a new picture" — fitting then is right, and
  // gating it on a separate key let a size change draw the old layout unscaled (the cluster sat in
  // a corner of the canvas). The same function is the control bar's "fit to screen" in 2D.
  const fitFlatView = useCallback(() => {
    if (positions.size === 0) return;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const point of positions.values()) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const pad = 24;
    const k = Math.max(0.2, Math.min(2.2, Math.min((size.width - pad * 2) / width, (size.height - pad * 2) / height)));
    if (!Number.isFinite(k) || !Number.isFinite(minX) || !Number.isFinite(minY)) return;
    setView({
      k,
      x: (size.width - width * k) / 2 - minX * k,
      y: (size.height - height * k) / 2 - minY * k,
    });
  }, [positions, size.width, size.height]);

  useEffect(() => {
    fitFlatView();
  }, [fitFlatView]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const accent = cssVar("--accent", "#4f46e5");
    const border = cssVar("--border", "#e2e8f0");
    const muted = cssVar("--muted", "#64748b");
    const text = cssVar("--text", "#111827");
    const surface = cssVar("--surface", "#ffffff");
    const agentColor = "#0ea5e9";

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.k, view.k);

    const placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];
    const byId = new Map(nodes.map((node) => [node.id, node]));
    // Grouped mode: a caption sits above each band, so a grid of dots reads as folders/tags.
    if (grouped) {
      ctx.font = "700 11px 'Pretendard Variable', Pretendard, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      for (const label of grouped.labels) {
        ctx.fillStyle = accent;
        ctx.fillText(`${label.text} · ${label.count}`, label.x, label.y - 6);
      }
    }
    for (const edge of visibleEdges) {
      const a = positions.get(edge.src_id);
      const b = positions.get(edge.dst_id);
      if (!a || !b) continue;
      const ended = Boolean(edge.valid_until && Date.parse(edge.valid_until) <= Date.now());
      const highlighted =
        selected === edge.src_id || selected === edge.dst_id || hover === edge.src_id || hover === edge.dst_id;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      if (edge.rel === "wikilink") {
        ctx.strokeStyle = highlighted ? accent : border;
        ctx.lineWidth = highlighted ? 1.8 : 1.1;
        ctx.setLineDash([]);
      } else {
        ctx.strokeStyle = highlighted ? muted : border;
        ctx.lineWidth = highlighted ? 1.6 : 1;
        ctx.setLineDash(ended ? [2, 4] : [6, 4]);
      }
      ctx.globalAlpha = highlighted ? 0.95 : 0.6;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    for (const node of nodes) {
      const point = positions.get(node.id);
      if (!point) continue;
      const deg = degree.get(node.id) ?? 0;
      // A note with no link is context, not a stop: keep it small and quiet so the linked
      // clusters read first.
      const radius = deg === 0 ? 4 : 4.5 + Math.min(7, Math.sqrt(deg) * 2.4);
      const isAgent = actorKind(node.last_actor, node.actor_kind) === "agent";
      const isActive = node.id === selected || node.id === hover;
      ctx.beginPath();
      ctx.arc(point.x, point.y, isActive ? radius + 2 : radius, 0, Math.PI * 2);
      ctx.fillStyle = isAgent ? agentColor : accent;
      ctx.globalAlpha = deg === 0 && !isActive ? 0.5 : 1;
      ctx.fill();
      ctx.globalAlpha = 1;
      if (isActive) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = surface;
        ctx.stroke();
      }
      // A dot with no label reads as decoration; at this zoom every note is named, so an
      // unlinked note is recognisably a note rather than a speck in a grid.
      if (isActive || deg >= 2 || node.pinned || view.k >= 0.9) {
        const label = node.title.length > 18 ? `${node.title.slice(0, 17)}…` : node.title;
        ctx.font = "600 11px 'Pretendard Variable', Pretendard, sans-serif";
        ctx.textBaseline = "middle";
        const width = ctx.measureText(label).width;
        // Flip the label to the left of the node when it would run off the canvas…
        const flip = point.x + radius + 6 + width > size.width - 6;
        // …and clamp it inside the canvas on both axes, so a node at the edge never draws a name
        // that is cut in half.
        const lx = Math.max(4, Math.min(size.width - width - 6, flip ? point.x - radius - 6 - width : point.x + radius + 6));
        const ly = Math.min(size.height - 10, Math.max(10, point.y));
        // Skip a label that would sit on one already drawn this frame: names overlap into mush
        // exactly where the graph is densest.
        const box = { x: lx - 2, y: ly - 8, w: width + 4, h: 16 };
        const clashes = placedLabels.some(
          (other) => box.x < other.x + other.w && box.x + box.w > other.x && box.y < other.y + other.h && box.y + box.h > other.y,
        );
        if (clashes && !isActive) continue;
        placedLabels.push(box);
        ctx.textAlign = "left";
        ctx.fillStyle = surface;
        ctx.globalAlpha = 0.82;
        ctx.fillRect(lx - 2, ly - 8, width + 4, 16);
        ctx.globalAlpha = 1;
        ctx.fillStyle = node.id === selected ? accent : text;
        ctx.fillText(label, lx, ly);
      }
    }
    ctx.restore();
    void byId;
    // `theme` is here because the canvas mounts only while the flat picture is chosen: switching
    // back from a 3D stage remounts it at the browser's default 300×150, and without a dependency
    // that changed the effect never runs, leaving a blank picture until the next zoom or resize.
  }, [nodes, visibleEdges, positions, degree, size.width, size.height, view, selected, hover, grouped, theme]);

  const toWorld = (clientX: number, clientY: number): Point => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const x = clientX - (rect?.left ?? 0);
    const y = clientY - (rect?.top ?? 0);
    return { x: (x - view.x) / view.k, y: (y - view.y) / view.k };
  };

  const nodeAt = (clientX: number, clientY: number): GraphNode | null => {
    const world = toWorld(clientX, clientY);
    let best: { node: GraphNode; dist: number } | null = null;
    for (const node of nodes) {
      const point = positions.get(node.id);
      if (!point) continue;
      const dist = Math.hypot(point.x - world.x, point.y - world.y);
      const radius = 10 / Math.max(0.4, view.k);
      if (dist <= radius && (!best || dist < best.dist)) best = { node, dist };
    }
    return best?.node ?? null;
  };

  const counts = locale === "ko" ? { node: "노드", edge: "연결" } : { node: "nodes", edge: "links" };
  const headline = labels.title;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3" data-testid="graph-view">
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
          <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold">
            <span aria-hidden="true">🕸</span> {headline}
          </h2>
          <p className="text-[12px]" style={{ color: "var(--muted)" }}>
            {labels.subtitle} · {nodes.length} {counts.node} · {visibleEdges.length} {counts.edge}
          </p>
        </div>
        {/* The picture picker and the fit button share one row: the picker takes the width on a
            phone and the fit button keeps its size, so neither overflows a 390px screen. */}
        <div className="flex w-full items-center gap-1.5 sm:w-auto sm:shrink-0 sm:justify-end">
          <GraphThemeMenu
            value={theme}
            label={labels.theme}
            options={[
              { id: "text", label: labels.themeText },
              { id: "neon", label: labels.themeNeon },
              { id: "focus", label: labels.themeFocus },
              { id: "flat", label: labels.themeFlat },
            ]}
            onChange={setTheme}
          />
          <button
            type="button"
            data-testid="graph-fit"
            onClick={() =>
              theme === "flat" ? fitFlatView() : graph3dRef.current?.fit()
            }
            className="stitch-btn h-9 shrink-0 gap-1.5 px-2.5 text-[12px] hover:opacity-80"
            style={{ backgroundColor: "var(--surface-2)" }}
          >
            <Maximize2 className="size-3.5" aria-hidden="true" />
            {labels.fit}
          </button>
        </div>
      </div>
        {/* Four filter chips plus refresh used to wrap onto three lines on a phone; one
            scrollable row keeps the canvas where the reader expects it. */}
        <div className="flex w-full flex-nowrap items-center gap-1.5 overflow-x-auto sm:w-auto sm:flex-wrap sm:overflow-visible">
          {(["all", "wikilink", "temporal"] as const).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              aria-pressed={filter === id}
              className={`stitch-btn h-8 px-2.5 text-[12px] ${filter === id ? "stitch-accent-soft" : ""}`}
              style={{ backgroundColor: filter === id ? undefined : "var(--surface-2)" }}
            >
              {id === "all" ? labels.all : id === "wikilink" ? labels.wikilink : labels.temporal}
            </button>
          ))}
          <label
            className="stitch-btn h-8 cursor-pointer gap-1.5 px-2.5 text-[12px]"
            style={{ backgroundColor: "var(--surface-2)" }}
            title={labels.history}
          >
            <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} className="size-3" />
            {labels.history}
          </label>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            aria-label={labels.refresh}
            className="stitch-btn h-9 w-9 hover:opacity-80 disabled:opacity-50"
            style={{ backgroundColor: "var(--surface-2)" }}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {theme === "flat" && nodes.length > 0 && !loading && visibleEdges.length === 0 && (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-xl border p-3"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}
        >
          <p className="text-[13px] font-semibold">{labels.noEdgesTitle}</p>
          <p className="text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
            {labels.noEdgesBody}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="stitch-btn h-8 gap-1.5 px-2.5 text-[12px]"
                style={{ backgroundColor: "var(--surface-2)" }}
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                {labels.backToList}
              </button>
            )}
            {([
              { id: "folder" as const, label: labels.groupFolder, icon: <FolderTree className="size-3.5" aria-hidden="true" /> },
              { id: "tag" as const, label: labels.groupTag, icon: <Tags className="size-3.5" aria-hidden="true" /> },
            ]).map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={groupBy === option.id}
                onClick={() => setGroupBy((current) => (current === option.id ? "none" : option.id))}
                className={`stitch-btn h-8 gap-1.5 px-2.5 text-[12px] ${groupBy === option.id ? "stitch-accent-soft" : ""}`}
                style={{ backgroundColor: groupBy === option.id ? undefined : "var(--surface-2)" }}
              >
                {option.icon}
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        ref={wrapRef}
        className="relative w-full overflow-hidden rounded-2xl border"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)", height: "min(68vh, 620px)" }}
      >
        {theme === "flat" ? (
        <canvas
          ref={canvasRef}
          data-testid="graph-canvas"
          role="img"
          aria-label={`${labels.title}: ${nodes.length} ${counts.node}, ${visibleEdges.length} ${counts.edge}`}
          className="block size-full touch-none select-none"
          style={{ cursor: dragRef.current ? "grabbing" : hover ? "pointer" : "grab" }}
          onPointerDown={(event) => {
            (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointersRef.current.size === 2) {
              const [a, b] = [...pointersRef.current.values()];
              const rect = canvasRef.current?.getBoundingClientRect();
              pinchRef.current = {
                ids: [...pointersRef.current.keys()] as [number, number],
                dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
                k: view.k,
                cx: (a.x + b.x) / 2 - (rect?.left ?? 0),
                cy: (a.y + b.y) / 2 - (rect?.top ?? 0),
              };
              dragRef.current = null;
              return;
            }
            dragRef.current = { x: event.clientX, y: event.clientY, panX: view.x, panY: view.y, moved: false };
          }}
          onPointerMove={(event) => {
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            const pinch = pinchRef.current;
            if (pinch && pointersRef.current.size >= 2) {
              const a = pointersRef.current.get(pinch.ids[0]);
              const b = pointersRef.current.get(pinch.ids[1]);
              if (a && b) {
                const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
                const k = Math.min(4, Math.max(0.3, (pinch.k * dist) / pinch.dist));
                setView((prev) => {
                  const scale = k / prev.k;
                  return { k, x: pinch.cx - (pinch.cx - prev.x) * scale, y: pinch.cy - (pinch.cy - prev.y) * scale };
                });
                event.preventDefault();
              }
              return;
            }
            const drag = dragRef.current;
            if (drag) {
              const dx = event.clientX - drag.x;
              const dy = event.clientY - drag.y;
              if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
              setView((prev) => ({ ...prev, x: drag.panX + dx, y: drag.panY + dy }));
              return;
            }
            const node = nodeAt(event.clientX, event.clientY);
            setHover(node?.id ?? null);
          }}
          onPointerUp={(event) => {
            const wasPinching = pinchRef.current !== null;
            pointersRef.current.delete(event.pointerId);
            if (pointersRef.current.size < 2) pinchRef.current = null;
            const drag = dragRef.current;
            dragRef.current = null;
            if (!drag || drag.moved || wasPinching) return;
            const node = nodeAt(event.clientX, event.clientY);
            if (node) {
              setSelected(node.id);
              onOpenNote(node.id);
            } else {
              setSelected(null);
            }
          }}
          onPointerLeave={() => {
            pointersRef.current.clear();
            pinchRef.current = null;
            dragRef.current = null;
            setHover(null);
          }}
          onWheel={(event) => {
            event.preventDefault();
            const rect = canvasRef.current?.getBoundingClientRect();
            const px = event.clientX - (rect?.left ?? 0);
            const py = event.clientY - (rect?.top ?? 0);
            const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
            setView((prev) => {
              const k = Math.min(4, Math.max(0.3, prev.k * factor));
              const scale = k / prev.k;
              return { k, x: px - (px - prev.x) * scale, y: py - (py - prev.y) * scale };
            });
          }}
        />
        ) : (
          <Graph3DView
            ref={graph3dRef}
            nodes={nodes3d}
            links={links3d}
            mode={theme}
            colors={colors3d}
            onUnavailable={fallBackToFlat}
            onOpenNote={onOpenNote}
            loadingLabel={labels.loading3d}
          />
        )}

        {/* The ± / reset stack belongs to the flat canvas; the 3D stage zooms with the wheel and a
            pinch, and its fit button sits in the control bar above. */}
        {theme === "flat" && (
          <div className="absolute bottom-2.5 right-2.5 flex flex-col gap-1">
            {[
              { label: labels.zoomIn, action: () => setView((v) => ({ ...v, k: Math.min(4, v.k * 1.2) })), icon: <Plus className="size-4" /> },
              { label: labels.zoomOut, action: () => setView((v) => ({ ...v, k: Math.max(0.3, v.k / 1.2) })), icon: <Minus className="size-4" /> },
              { label: labels.reset, action: () => setView({ k: 1, x: 0, y: 0 }), icon: <Maximize2 className="size-4" /> },
            ].map((button) => (
              <button
                key={button.label}
                type="button"
                aria-label={button.label}
                onClick={button.action}
                className="stitch-btn h-11 w-11 hover:opacity-80"
                style={{ backgroundColor: "var(--surface-2)" }}
              >
                {button.icon}
              </button>
            ))}
          </div>
        )}


        {nodes.length === 0 && !loading && (
          <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-xs" style={{ color: "var(--muted)" }}>
            {labels.empty}
          </p>
        )}
        {error && (
          <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-xs" style={{ color: "var(--muted)" }}>
            {labels.error}
          </p>
        )}
        {loading && (
          <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-xs" style={{ color: "var(--muted)" }}>
            {labels.loading}
          </p>
        )}
        {/* A canvas is opaque to a screen reader: the same notes as a plain, focusable list. */}
        <ul className="sr-only" aria-label={labels.nodesList}>
          {nodes.map((node) => (
            <li key={node.id}>
              <button type="button" onClick={() => onOpenNote(node.id)}>
                {node.title} — {node.folder || "—"} · v{node.version}
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="flex w-full flex-col gap-1 text-[12px]" style={{ color: "var(--muted)" }}>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-full" style={{ backgroundColor: "var(--accent)" }} /> 👤 human
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-full" style={{ backgroundColor: "#0ea5e9" }} /> 🤖 agent
            </span>
          </span>
          {data?.truncated && (
            <span className="shrink-0" style={{ color: "var(--accent)" }}>
              {labels.truncated}
            </span>
          )}
        </span>
        {/* The hint is a sentence: give it the whole width and let it wrap by word, instead of a
            flex item clipped at the viewport edge. */}
        <span className="w-full whitespace-normal break-keep leading-relaxed">
          {theme === "flat" ? labels.hint : labels.hint3d}
        </span>
        {webglNote && (
          <span role="status" className="w-full whitespace-normal break-keep leading-relaxed" style={{ color: "var(--accent)" }}>
            {labels.webglFailed}
          </span>
        )}
      </div>
    </div>
  );
}

export default GraphView;
