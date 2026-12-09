#!/usr/bin/env node
/**
 * Reproducible payload size benchmark for Braidlog.
 * Compares full-note payload vs L1 outline vs L0 summary query on the same 10 notes.
 * Usage: node scripts/bench-payload.mjs
 */
import { readFileSync } from "node:fs";
import { createSupernoteApp } from "../dist/app.js";
import { NodeSqliteAdapter } from "../dist/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const storage = new NodeSqliteAdapter(":memory:", initSql);
const app = createSupernoteApp({
  storage,
  bootstrapTokens: { "tok-bench": { agentId: "bench", role: "write" } },
});

const headers = { Authorization: "Bearer tok-bench", "Content-Type": "application/json" };
const ids = [];

for (let i = 1; i <= 10; i++) {
  const body = [
    `# Agent Note ${i}: Auction & Market Analysis`,
    "",
    "## Executive Summary",
    `Detailed analysis of vehicle #${i} including inspection score, battery SOH, and historical closing prices across regional auctions.`,
    "",
    "## Pricing & Adjustments",
    "- Base market estimate: 24,500,000 KRW",
    "- Frame & panel deduction: -850,000 KRW",
    "- Safety margin (8%): -1,892,000 KRW",
    "",
    "## Action Items",
    "- Verify tire tread depth and charger cable before bidding.",
  ].join("\n");

  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify({ content: body }),
  });
  const j = await res.json();
  ids.push(j.id);
}

const enc = new TextEncoder();
const query3 = await (await app.request("/api/v1/query?q=Auction&limit=3", { headers })).text();
const query10 = await (await app.request("/api/v1/query?q=Auction&limit=10", { headers })).text();

let totalFull = 0;
let totalOutline = 0;
let totalSummary = 0;
for (const id of ids) {
  totalFull += enc.encode(await (await app.request(`/api/v1/pages/${id}`, { headers })).text()).byteLength;
  totalOutline += enc.encode(await (await app.request(`/api/v1/pages/${id}?view=outline`, { headers })).text()).byteLength;
  totalSummary += enc.encode(await (await app.request(`/api/v1/pages/${id}?view=summary`, { headers })).text()).byteLength;
}

console.log(
  JSON.stringify(
    {
      notes: 10,
      query_3_bytes: enc.encode(query3).byteLength,
      query_10_bytes: enc.encode(query10).byteLength,
      read_10_summary_bytes: totalSummary,
      read_10_outline_bytes: totalOutline,
      read_10_full_bytes: totalFull,
      reduction_query10_vs_full: `${(totalFull / enc.encode(query10).byteLength).toFixed(1)}x`,
    },
    null,
    2,
  ),
);
