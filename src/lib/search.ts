/**
 * Retrieval building blocks for "tokenomics v2".
 *
 * The search path was a chain (FTS5 → vector → AI expansion → LIKE): every query paid for the
 * previous miss, and only one ranking ever reached the caller. These helpers are the pure parts
 * of the replacement — rank fusion, field projection and a token budget — so they can be tested
 * without a database, a vector index or a model.
 */

/**
 * Reciprocal rank fusion: `score(d) = Σ 1 / (k + rank_i(d))`.
 *
 * Rank fusion is what lets an exact `bm25` hit and a semantic neighbour share one list without
 * pretending their scores are comparable. `k = 60` is the value from the original RRF paper and
 * flattens the top of each list enough that a document found by both engines wins.
 */
export function reciprocalRankFusion(lists: string[][], k = 60, weights?: number[]): string[] {
  const scores = new Map<string, number>();
  lists.forEach((list, listIndex) => {
    const weight = weights?.[listIndex] ?? 1;
    const seen = new Set<string>();
    list.forEach((id, rank) => {
      if (!id || seen.has(id)) return; // one list contributes a document once, at its best rank
      seen.add(id);
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + rank + 1));
    });
  });
  return [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
}

/** Rough token estimate: 1 per 4 Latin characters, 1 per 1.5 Korean/Japanese characters. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let latin = 0;
  let wide = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x7f) latin++;
    else wide++;
  }
  return Math.ceil(latin / 4) + Math.ceil(wide / 1.5);
}

export interface BudgetResult<T> {
  items: T[];
  truncated: boolean;
  estimated_tokens: number;
}

/**
 * Cut the lowest-ranked items until the payload fits `maxTokens`.
 *
 * The first item is always kept: an empty answer to "this note, but short" is worse than an
 * answer that overruns by a few tokens. The estimate deliberately counts the JSON, not just the
 * prose, because that is what the caller pays for.
 */
export function trimToTokenBudget<T>(items: T[], maxTokens: number, tokensOf: (item: T) => number = defaultTokens): BudgetResult<T> {
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    return { items, truncated: false, estimated_tokens: items.reduce((sum, item) => sum + tokensOf(item), 0) };
  }
  const kept: T[] = [];
  let used = 0;
  for (const item of items) {
    const cost = tokensOf(item);
    if (kept.length > 0 && used + cost > maxTokens) {
      return { items: kept, truncated: true, estimated_tokens: used };
    }
    kept.push(item);
    used += cost;
  }
  return { items: kept, truncated: false, estimated_tokens: used };
}

function defaultTokens(item: unknown): number {
  try {
    return estimateTokens(JSON.stringify(item));
  } catch {
    return 0;
  }
}

/**
 * Keep only the requested fields (plus `id`, which every caller needs to act on a row).
 * An empty or unknown field list is ignored so a typo cannot blank a response.
 */
export function projectFields<T extends Record<string, unknown>>(rows: T[], fields: string[] | null): T[] {
  if (!fields || fields.length === 0) return rows;
  const keep = new Set(["id", ...fields.filter(Boolean)]);
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) if (keep.has(key)) out[key] = value;
    return out as T;
  });
}

/** `fields=id,title` → `["id","title"]`; an empty value means "everything". */
export function parseFieldsParam(raw: string | undefined | null): string[] | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const fields = value
    .split(",")
    .map((field) => field.trim())
    .filter((field) => /^[A-Za-z0-9_]+$/.test(field));
  return fields.length > 0 ? fields : null;
}
