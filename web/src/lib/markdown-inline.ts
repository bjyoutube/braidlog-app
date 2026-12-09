/**
 * Pure inline-Markdown helpers, kept free of React so the contract tests can exercise them.
 */

/**
 * Split one GFM table row into cells.
 *
 * A pipe separates cells only outside a code span: `` | `a|b` | c | `` is three cells and the
 * middle one keeps its literal pipe (audit L6). Escaped pipes (`a \| b`) stay one cell whose text
 * is `a | b`, exactly as before. Backtick runs are tracked by length so a `` ``code`` `` span
 * (which itself contains single backticks) closes on its own delimiter, not on the first tick.
 */
export function splitTableRow(line: string): string[] {
  const inner = line.replace(/^\s*\|/, "").replace(/\|\s*$/, "");
  const cells: string[] = [];
  let cell = "";
  // 0 = outside a code span; otherwise the length of the backtick run that opened it.
  let fence = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (fence === 0) {
      if (ch === "\\" && inner[i + 1] === "|") {
        cell += "|";
        i++;
        continue;
      }
      if (ch === "\\" && inner[i + 1] === "\\") {
        cell += "\\";
        i++;
        continue;
      }
      if (ch === "|") {
        cells.push(cell.trim());
        cell = "";
        continue;
      }
      if (ch === "`") {
        let run = 1;
        while (inner[i + run] === "`") run++;
        fence = run;
        cell += "`".repeat(run);
        i += run - 1;
        continue;
      }
      cell += ch;
      continue;
    }
    // Inside a code span: only a backtick run at least as long as the opener closes it.
    if (ch === "`") {
      let run = 1;
      while (inner[i + run] === "`") run++;
      if (run >= fence) fence = 0;
      cell += "`".repeat(run);
      i += run - 1;
      continue;
    }
    cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * Parse one inline link/image token. The URL may contain balanced parentheses
 * (`https://en.wikipedia.org/wiki/Foo_(bar)`), which `[^)]+` used to cut short (audit L6).
 */
export function parseInlineLink(token: string): { image: boolean; label: string; url: string } | null {
  const m = /^(!?)\[([^\]]*)\]\(((?:[^()]|\([^()]*\))*)\)$/.exec(token);
  if (!m) return null;
  return { image: m[1] === "!", label: m[2], url: m[3] };
}

/**
 * A GFM table "delimiter row" (`| --- | :-: |`). After a row has been split by
 * `splitTableRow`, any cell whose text is only dashes/colons marks the row as a delimiter.
 */
export function isTableDelimiterRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}
