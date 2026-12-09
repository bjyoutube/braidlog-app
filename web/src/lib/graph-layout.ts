/**
 * Layout for the graph view, kept out of the React component so it can be unit-tested and so a
 * layout never depends on animation timing.
 *
 * A workspace is usually a few dense clusters plus many notes with no link at all. A pure
 * Fruchterman–Reingold relaxation pushes those isolated notes to the edge until they form a ring
 * (the first version of this file did exactly that). So the start is a **grid**, isolated notes
 * keep a slot in a tidy outer band, and only connected notes are relaxed — edges pull their
 * endpoints together while a mild repulsion keeps the clusters readable.
 *
 * Deterministic for the same input (no `Math.random`), so screenshots and tests are stable.
 */
export interface GraphLayoutNode {
  id: string;
}

export interface GraphLayoutEdge {
  src_id: string;
  dst_id: string;
}

export interface Point {
  x: number;
  y: number;
}

const PADDING = 30;

function hashUnit(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0xffffffff;
}

export function layoutGraph(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  width: number,
  height: number,
  iterations = 90,
): Map<string, Point> {
  const out = new Map<string, Point>();
  const count = nodes.length;
  if (count === 0 || width <= 0 || height <= 0) return out;

  const ids = nodes.map((node) => node.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const linked = new Uint8Array(count);
  const links: Array<[number, number]> = [];
  for (const edge of edges) {
    const a = index.get(edge.src_id);
    const b = index.get(edge.dst_id);
    if (a === undefined || b === undefined || a === b) continue;
    links.push([a, b]);
    linked[a] = 1;
    linked[b] = 1;
  }
  const connected: number[] = [];
  const isolated: number[] = [];
  for (let i = 0; i < count; i++) (linked[i] ? connected : isolated).push(i);

  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const innerW = Math.max(1, width - PADDING * 2);
  const innerH = Math.max(1, height - PADDING * 2);
  const cx = width / 2;
  const cy = height / 2;

  // Connected notes get the central area (a jittered grid, largest component first by nature of
  // the order); isolated notes line up underneath in a compact band so they stay visible.
  const connectedRatio = count === 0 ? 0 : connected.length / count;
  const centerH = innerH * (isolated.length === 0 ? 1 : Math.min(0.75, Math.max(0.5, 0.9 * connectedRatio + 0.3)));

  const place = (indices: number[], left: number, top: number, areaW: number, areaH: number) => {
    if (indices.length === 0) return;
    // Keep the grid roughly proportional to the area it fills.
    const cols = Math.max(1, Math.round(Math.sqrt((indices.length * areaW) / Math.max(1, areaH))));
    const rows = Math.ceil(indices.length / cols);
    const stepX = cols > 1 ? areaW / (cols - 1) : 0;
    const stepY = rows > 1 ? areaH / (rows - 1) : 0;
    indices.forEach((idx, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const jitterX = (hashUnit(ids[idx]) - 0.5) * Math.min(18, stepX * 0.35);
      const jitterY = (hashUnit(`${ids[idx]}#y`) - 0.5) * Math.min(18, stepY * 0.35);
      xs[idx] = left + (cols > 1 ? col * stepX : areaW / 2) + jitterX;
      ys[idx] = top + (rows > 1 ? row * stepY : areaH / 2) + jitterY;
    });
  };

  place(connected, PADDING, PADDING, innerW, centerH);
  place(isolated, PADDING, PADDING + centerH + (isolated.length > 0 ? 18 : 0), innerW, Math.max(0, innerH - centerH - 18));

  // Relax only what has an edge; isolated notes keep their tidy slot.
  if (connected.length > 1 && links.length > 0) {
    const k = Math.max(26, Math.sqrt((innerW * centerH) / Math.max(1, connected.length)) * 0.55);
    const iterationsSafe = Math.max(1, Math.min(200, Math.trunc(iterations)));
    const dx = new Float64Array(count);
    const dy = new Float64Array(count);
    const temperature = Math.min(innerW, centerH) * 0.08;

    for (let step = 0; step < iterationsSafe; step++) {
      for (const idx of connected) {
        dx[idx] = 0;
        dy[idx] = 0;
      }
      // Repulsion between connected-area notes only.
      for (let i = 0; i < connected.length; i++) {
        const a = connected[i];
        for (let j = i + 1; j < connected.length; j++) {
          const b = connected[j];
          let vx = xs[a] - xs[b];
          let vy = ys[a] - ys[b];
          let dist2 = vx * vx + vy * vy;
          if (dist2 < 0.01) {
            vx = hashUnit(ids[a]) - 0.5 || 0.1;
            vy = hashUnit(`${ids[b]}#y`) - 0.5 || 0.1;
            dist2 = vx * vx + vy * vy;
          }
          const dist = Math.sqrt(dist2);
          const force = (k * k * 0.55) / dist;
          const fx = (vx / dist) * force;
          const fy = (vy / dist) * force;
          dx[a] += fx;
          dy[a] += fy;
          dx[b] -= fx;
          dy[b] -= fy;
        }
      }
      for (const [a, b] of links) {
        const vx = xs[a] - xs[b];
        const vy = ys[a] - ys[b];
        const dist = Math.max(0.01, Math.sqrt(vx * vx + vy * vy));
        const force = (dist * dist) / k;
        const fx = (vx / dist) * force;
        const fy = (vy / dist) * force;
        dx[a] -= fx;
        dy[a] -= fy;
        dx[b] += fx;
        dy[b] += fy;
      }
      const cooling = temperature * (1 - step / iterationsSafe);
      for (const idx of connected) {
        // Gravity toward the connected area's centre keeps a cluster from drifting and keeps a
        // pair of linked notes at a readable distance instead of pinning to the frame.
        dx[idx] += (cx - xs[idx]) * 0.035;
        dy[idx] += (cy - ys[idx]) * 0.035;
        const len = Math.max(0.001, Math.sqrt(dx[idx] * dx[idx] + dy[idx] * dy[idx]));
        const move = Math.min(len, cooling);
        xs[idx] = Math.min(width - PADDING, Math.max(PADDING, xs[idx] + (dx[idx] / len) * move));
        ys[idx] = Math.min(height - PADDING, Math.max(PADDING, ys[idx] + (dy[idx] / len) * move));
      }
    }
  }

  ids.forEach((id, i) => out.set(id, { x: xs[i], y: ys[i] }));
  return out;
}

export interface GroupedLayout {
  positions: Map<string, Point>;
  /** Caption of each group, placed above the first row of its block. */
  labels: Array<{ text: string; x: number; y: number; count: number }>;
}

/**
 * Grouped layout: notes are laid out in labelled bands (by folder or by tag) instead of being
 * relaxed.
 *
 * With zero edges there is nothing for a force layout to say — the brief calls that an
 * unexplained grid. Grouping gives the same notes a readable structure: every band is one folder
 * (or one tag, with `미분류` for the rest), sorted largest first, and the caption says how many
 * notes it holds.
 */
export function layoutGrouped(
  nodes: GraphLayoutNode[],
  groupOf: (id: string) => string,
  width: number,
  height: number,
  ungroupedLabel = "—",
): GroupedLayout {
  const positions = new Map<string, Point>();
  const labels: GroupedLayout["labels"] = [];
  const count = nodes.length;
  if (count === 0 || width <= 0 || height <= 0) return { positions, labels };

  const groups = new Map<string, string[]>();
  for (const node of nodes) {
    const key = groupOf(node.id).trim() || ungroupedLabel;
    const list = groups.get(key);
    if (list) list.push(node.id);
    else groups.set(key, [node.id]);
  }
  const ordered = [...groups.entries()]
    .map(([text, ids]) => ({ text, ids: ids.sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => b.ids.length - a.ids.length || a.text.localeCompare(b.text));

  const innerW = Math.max(1, width - PADDING * 2);
  const cols = Math.max(1, Math.min(8, Math.round(innerW / 150)));
  const stepX = cols > 1 ? innerW / (cols - 1) : 0;

  // One caption row per group plus its note rows; the cell height shrinks so every group fits.
  const totalRows = ordered.reduce((sum, group) => sum + Math.ceil(group.ids.length / cols) + 1, 0);
  const innerH = Math.max(1, height - PADDING * 2);
  const stepY = totalRows > 1 ? Math.min(34, Math.max(12, innerH / (totalRows - 1))) : 0;

  let row = 0;
  for (const group of ordered) {
    labels.push({
      text: group.text,
      count: group.ids.length,
      x: PADDING,
      y: PADDING + row * stepY,
    });
    row += 1;
    group.ids.forEach((id, index) => {
      const col = index % cols;
      const line = Math.floor(index / cols);
      positions.set(id, {
        x: PADDING + (cols > 1 ? col * stepX : innerW / 2),
        y: PADDING + (row + line) * stepY,
      });
    });
    row += Math.ceil(group.ids.length / cols);
  }
  return { positions, labels };
}
