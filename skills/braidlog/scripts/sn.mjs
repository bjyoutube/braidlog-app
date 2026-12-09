#!/usr/bin/env node
/**
 * Zero-dependency Braidlog CLI helper for AI agents (Node 22+).
 * Usage:
 *   BRAIDLOG_URL=http://127.0.0.1:8787 \
 *   BRAIDLOG_TOKEN=<YOUR_TOKEN> \
 *   node skills/braidlog/scripts/sn.mjs <health|query|read|ingest|stats> [args...]
 *
 * Examples:
 *   sn.mjs query "Tokenomics"              # L0 search
 *   sn.mjs query "Tokenomics" --toon       # compact `OK|mode=...` wire format
 *   sn.mjs query --cursor "<updated_at>|<id>" --limit 10   # keyset page (list mode)
 *   sn.mjs query --toon --limit 5          # list mode in TOON (no q)
 *   sn.mjs read <id> outline               # L1 headings
 *   sn.mjs read <id> --since 3             # incremental block diff since v3
 */
import fs from "node:fs";

// SUPERNOTE_* is a legacy fallback for older installs; BRAIDLOG_* takes precedence.
const base = (process.env.BRAIDLOG_URL || process.env.SUPERNOTE_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const token = process.env.BRAIDLOG_TOKEN || process.env.SUPERNOTE_TOKEN || "";
const [cmd, ...args] = process.argv.slice(2);

/** Split `--flag=value`, `--flag value`, `--bool` from positional args. */
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--toon") {
      flags.toon = true;
    } else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        flags[a.slice(2)] = argv[i + 1];
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function req(path, opts = {}) {
  const headers = { Authorization: `Bearer ${token}`, ...(opts.headers || {}) };
  const res = await fetch(`${base}${path}`, { ...opts, headers });
  const text = await res.text();
  if (!res.ok || text.trimStart().startsWith("ERR|")) {
    console.error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    process.exit(1);
  }
  return text;
}

const USAGE =
  "Commands: health | query [q] [--toon] [--limit N] [--offset N | --cursor <updated_at>|<id>] | read <id> [summary|outline|full] [--since N] | ingest <file> | stats";

if (!cmd || cmd === "health") {
  console.log(await req("/api/v1/health"));
} else if (cmd === "query") {
  const { positional, flags } = parseArgs(args);
  // A bare numeric positional is the legacy shorthand for --offset.
  const legacyOffset = positional.find((a) => /^\d+$/.test(a));
  const qText = positional.filter((a) => !/^\d+$/.test(a)).join(" ");
  const limit = Number(flags.limit ?? 10);
  const params = [`q=${encodeURIComponent(qText)}`, `limit=${limit}`];
  if (flags.cursor !== undefined) {
    params.push(`cursor=${encodeURIComponent(flags.cursor)}`);
  } else {
    params.push(`offset=${Number(flags.offset ?? legacyOffset ?? 0)}`);
  }
  if (flags.toon) params.push("format=toon");
  console.log(await req(`/api/v1/query?${params.join("&")}`));
} else if (cmd === "read") {
  const { positional, flags } = parseArgs(args);
  const id = positional[0];
  if (!id) {
    console.error("Usage: sn.mjs read <id> [summary|outline|full] [--since N]");
    process.exit(2);
  }
  const view = positional[1] || "outline";
  const query =
    flags.since !== undefined
      ? `since_version=${Number(flags.since)}`
      : `view=${encodeURIComponent(view)}`;
  console.log(await req(`/api/v1/pages/${encodeURIComponent(id)}?${query}`));
} else if (cmd === "ingest") {
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("Usage: sn.mjs ingest <markdown-file>");
    process.exit(2);
  }
  const content = fs.readFileSync(file, "utf8");
  console.log(
    await req("/api/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  );
} else if (cmd === "stats") {
  console.log(await req("/api/v1/agent/stats"));
} else {
  console.error(USAGE);
  process.exit(2);
}
