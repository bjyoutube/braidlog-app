/**
 * Line diff used by the version-history viewer (green additions, red removals).
 *
 * The server has the same matcher in `src/lib/note-utils.ts` (`lineDiff`) for agents that
 * read a diff over the API; this copy keeps the web bundle free of server imports.
 * Matching is content based (longest common subsequence), so an edit shows as one removed
 * and one added line instead of repainting everything below it.
 */

export interface LineDiffRow {
  type: "same" | "add" | "del";
  text: string;
}

function lcsMatch(a: string[], b: string[]): number[] {
  const n = a.length;
  const m = b.length;
  const pair = new Array<number>(n).fill(-1);
  if (n === 0 || m === 0) return pair;
  if (n * m > 4_000_000) {
    for (let i = 0; i < Math.min(n, m); i++) if (a[i] === b[i]) pair[i] = i;
    return pair;
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + (j + 1)] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + (j + 1)]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pair[i] = j;
      i++;
      j++;
    } else if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
      i++;
    } else {
      j++;
    }
  }
  return pair;
}

export function lineDiff(prevMd: string, nextMd: string, maxRows = 400): LineDiffRow[] {
  const prev = prevMd.replace(/\r\n/g, "\n").split("\n");
  const next = nextMd.replace(/\r\n/g, "\n").split("\n");
  const prevMatch = lcsMatch(prev, next);
  const matchedNext = new Set<number>();
  for (const target of prevMatch) if (target >= 0) matchedNext.add(target);
  const rows: LineDiffRow[] = [];
  let p = 0;
  let n = 0;
  while (p < prev.length && n < next.length) {
    if (prevMatch[p] === n) {
      rows.push({ type: "same", text: prev[p] });
      p++;
      n++;
      continue;
    }
    if (prevMatch[p] < 0) {
      rows.push({ type: "del", text: prev[p] });
      p++;
      continue;
    }
    if (!matchedNext.has(n)) {
      rows.push({ type: "add", text: next[n] });
      n++;
      continue;
    }
    rows.push({ type: "del", text: prev[p] });
    p++;
  }
  while (p < prev.length) {
    rows.push({ type: "del", text: prev[p] });
    p++;
  }
  while (n < next.length) {
    rows.push({ type: "add", text: next[n] });
    n++;
  }
  return rows.length > maxRows ? rows.slice(0, maxRows) : rows;
}
