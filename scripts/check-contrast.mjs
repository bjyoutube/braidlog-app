/**
 * Checks WCAG 2.1 AA (4.5:1) contrast ratios for theme tokens in CSS.
 * Usage: node scripts/check-contrast.mjs [path/to/themes.css]
 */

import { readFileSync } from "node:fs";
import process from "node:process";

const CORE_TOKENS = [
  "--bg",
  "--surface",
  "--text",
  "--muted",
  "--accent-soft-text",
  "--error-text",
  "--success-text",
];

const ALL_CHECKED_TOKENS = new Set([...CORE_TOKENS, "--surface-2"]);

const CHECKS = [
  ["--text", "--bg", false],
  ["--text", "--surface", false],
  ["--muted", "--bg", false],
  ["--muted", "--surface", false],
  ["--muted", "--surface-2", true],
  ["--accent-soft-text", "--surface", false],
  ["--accent-soft-text", "--surface-2", true],
  ["--error-text", "--surface", false],
  ["--success-text", "--surface", false],
];

const MIN_RATIO = 4.5;
const HEX6_RE = /^#[0-9a-fA-F]{6}$/;

function stripComments(css) {
  let out = "";
  let quote = null;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < css.length) {
        out += css[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    out += ch;
  }

  return out;
}

function extractBlocks(css) {
  const blocks = [];
  let selector = "";
  let body = "";
  let depth = 0;
  let quote = null;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (depth === 0) selector += ch;
      else body += ch;
      if (ch === "\\" && i + 1 < css.length) {
        const next = css[++i];
        if (depth === 0) selector += next;
        else body += next;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      if (depth === 0) selector += ch;
      else body += ch;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) {
        body = "";
      } else {
        body += ch;
      }
      depth++;
      continue;
    }
    if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0) {
          const trimmedSelector = selector.trim();
          if (trimmedSelector.startsWith("@") && body.includes("{")) {
            blocks.push(...extractBlocks(body));
          } else {
            blocks.push({ selector: trimmedSelector, body });
          }
          selector = "";
          body = "";
        } else {
          body += ch;
        }
      }
      continue;
    }
    if (depth === 0) {
      if (ch === ";" && selector.trim().startsWith("@")) {
        selector = "";
      } else {
        selector += ch;
      }
    } else {
      body += ch;
    }
  }

  return blocks;
}

function parseDeclarations(body) {
  const decls = new Map();
  let current = "";
  let quote = null;

  const flush = () => {
    const idx = current.indexOf(":");
    if (idx !== -1) {
      const prop = current.slice(0, idx).trim();
      const val = current.slice(idx + 1).trim();
      if (prop.startsWith("--")) {
        decls.set(prop, val);
      }
    }
    current = "";
  };

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < body.length) {
        current += body[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ";") {
      flush();
    } else {
      current += ch;
    }
  }

  if (current.trim()) flush();
  return decls;
}

function isThemeBlock(selector, decls) {
  for (const key of decls.keys()) {
    if (ALL_CHECKED_TOKENS.has(key)) return true;
  }
  return selector
    .split(",")
    .some((part) =>
      /^(?:\[data-theme\s*=[^\]]+\]|\.theme-[a-zA-Z0-9_-]+)$/.test(part.trim())
    );
}

function extractThemeName(selector) {
  const dataTheme = selector.match(
    /\[data-theme\s*=\s*["']?([^"'\]]+)["']?\s*\]/
  );
  if (dataTheme) return dataTheme[1].trim();
  const themeClass = selector.match(/\.theme-([a-zA-Z0-9_-]+)/);
  if (themeClass) return themeClass[1];
  if (/(?:^|,)\s*:root\s*(?:,|$)/.test(selector)) return "default";
  return selector.replace(/\s+/g, " ").trim();
}

function parseHex6(value) {
  if (!HEX6_RE.test(value)) return null;
  return [
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
  ];
}

function relativeLuminance([r, g, b]) {
  const linearize = (channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
  );
}

function contrastRatio(rgb1, rgb2) {
  const l1 = relativeLuminance(rgb1);
  const l2 = relativeLuminance(rgb2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function printTable(rows) {
  const headers = ["theme", "pair", "ratio", "status"];
  const formatted = rows.map((r) => [
    r.theme,
    r.pair,
    r.ratio === null ? "N/A" : r.ratio.toFixed(2),
    r.pass ? "PASS" : "FAIL",
  ]);
  const widths = headers.map((h, idx) =>
    Math.max(h.length, ...formatted.map((row) => row[idx].length))
  );
  const formatRow = (row) =>
    row
      .map((cell, idx) => {
        if (idx === row.length - 1) return cell;
        return idx === 2
          ? cell.padStart(widths[idx])
          : cell.padEnd(widths[idx]);
      })
      .join("  ");

  console.log(formatRow(headers));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const row of formatted) {
    console.log(formatRow(row));
  }
}

const filePath = process.argv[2] || "web/src/themes.css";

let css;
try {
  css = readFileSync(filePath, "utf8");
} catch (err) {
  console.error(`Failed to read "${filePath}": ${err.message}`);
  process.exit(1);
}

const blocks = extractBlocks(stripComments(css));
const results = [];
let themeCount = 0;

for (const { selector, body } of blocks) {
  const decls = parseDeclarations(body);
  if (!isThemeBlock(selector, decls)) continue;

  themeCount++;
  const theme = extractThemeName(selector);
  const tokens = new Map();

  for (const name of ALL_CHECKED_TOKENS) {
    const raw = decls.get(name);
    if (raw !== undefined) {
      const rgb = parseHex6(raw);
      if (rgb) tokens.set(name, rgb);
    }
  }

  for (const core of CORE_TOKENS) {
    if (!tokens.has(core)) {
      results.push({
        theme,
        pair: `${core} (missing)`,
        ratio: null,
        pass: false,
      });
    }
  }

  for (const [fg, bg, optionalBg] of CHECKS) {
    if (optionalBg && !tokens.has(bg)) continue;
    if (!tokens.has(fg) || !tokens.has(bg)) continue;

    const ratio = contrastRatio(tokens.get(fg), tokens.get(bg));
    results.push({
      theme,
      pair: `${fg} on ${bg}`,
      ratio,
      pass: ratio >= MIN_RATIO,
    });
  }
}

if (themeCount === 0) {
  console.error(`No theme blocks found in "${filePath}".`);
  process.exit(1);
}

printTable(results);

const failures = results.filter((r) => !r.pass);
if (failures.length > 0) {
  console.log("\nFailing pairs:");
  for (const f of failures) {
    const detail =
      f.ratio === null
        ? "missing or non-6-digit hex"
        : `${f.ratio.toFixed(2)} < ${MIN_RATIO.toFixed(1)}`;
    console.log(`- ${f.theme}: ${f.pair} (${detail})`);
  }
  process.exit(1);
}