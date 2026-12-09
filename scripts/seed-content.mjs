/**
 * Shared demo fixtures for both seeders:
 *   - `scripts/seed-demo.mjs` seeds a *running* instance over HTTP (remote demo).
 *   - `scripts/run-local-demo.mjs` seeds a fresh local SQLite file before boot.
 *
 * Keep this file dependency-free and English-only: the demo is public.
 */
import { readFileSync } from "node:fs";

/** Default demo notes: short generic fixtures, zero personal data. */
export const DEMO_NOTES = [
  "# Team of Agents — Architecture Overview\n\nA team of AI agents braids its work into one SQLite knowledge hub with scoped tokens and byte-level telemetry. See [[Tokenomics Benchmark]].",
  "# Tokenomics Benchmark\n\n- Braidlog search (`npm run bench`, 10-note fixture): **1,454 B (3 notes)** / **4,589 B (10 notes)**\n- Layered reads (10 notes): L0 summary **3,441 B** / L1 outline **2,972 B** / Full **7,044 B**\n- Incremental diff (`?since_version=<N>`): changed blocks only, instead of re-downloading the body.",
  "# Temporal Knowledge Graph\n\nSingle-cardinality facts (`price`, `status`) automatically supersede prior values via `superseded_by` while preserving `as_of` history. Wikilink mentions in any note auto-sync graph edges, so neighbors appear without a manual sync call.",
];

/**
 * Where each demo note lives in the workspace: folder path, pin, archive state.
 * Keeps the public demo useful for touring the folder tree, the Pinned view and the Archive.
 */
export const DEMO_LAYOUT = new Map([
  ["Braidlog — Capability Showcase", { folder: "demo", pinned: true, status: "normal" }],
  ["Team of Agents — Architecture Overview", { folder: "demo/agents", pinned: false, status: "normal" }],
  ["Tokenomics Benchmark", { folder: "demo/benchmark", pinned: false, status: "normal" }],
  ["Temporal Knowledge Graph", { folder: "demo/graph", pinned: false, status: "archived" }],
]);

/** Old showcase titles → the new Braidlog title, so a rename updates the same memo instead of duplicating it. */
export const LEGACY_TITLES = new Map([["Braidlog — Capability Showcase", ["Supernote v2 — Capability Showcase"]]]);

/** The long capability tour that exercises wikilinks, L1 headings, tables and code blocks. */
export function loadSeedNotes() {
  const showcase = readFileSync(new URL("./seed-showcase.md", import.meta.url), "utf8");
  return [...DEMO_NOTES, showcase];
}
