// Shaping a JSON answer: weak ETags/304 and the token-budget projection.
import type { Context } from "hono";
import { parseFieldsParam, projectFields, trimToTokenBudget } from "../../lib/search.js";
  // --- Weak ETag / 304 conditional responses for list surfaces ---
  function weakEtagOf(text: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch ^ ((i & 0xff) << 8);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    const hashHex = (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
    return `W/"${text.length.toString(16)}-${hashHex}"`;
  }

  function respondJsonWithEtag(c: Context, body: unknown): Response {
    const text = JSON.stringify(body);
    const etag = weakEtagOf(text);
    const normEtag = etag.replace(/^W\//i, "").toLowerCase();
    const inm = c.req.header("if-none-match") ?? "";
    const hit =
      inm.length > 0 &&
      inm
        .split(",")
        .map((s) => s.trim().replace(/^W\//i, "").toLowerCase())
        .some((s) => s === "*" || s === normEtag);
    if (hit) {
      return c.body(null, 304, { ETag: etag, "Cache-Control": "no-cache", Vary: "Authorization" });
    }
    return c.body(text, 200, {
      ETag: etag,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-cache",
      Vary: "Authorization",
    });
  }

  /**
   * Apply a caller's projection (`fields=a,b`) and token budget (`max_tokens=800`) to a page of
   * rows. Tokenomics v2: an agent that only needs `id,title` should not pay for summaries, and a
   * caller with a fixed context window gets the top rows plus `truncated: true` instead of a
   * payload it has to cut itself.
   */
  function shapePage(c: Context, rows: Array<Record<string, unknown>>): {
    items: Array<Record<string, unknown>>;
    truncated: boolean;
    estimated_tokens: number;
  } {
    const fields = parseFieldsParam(c.req.query("fields"));
    const projected = fields ? projectFields(rows, fields) : rows;
    const rawMax = Number(c.req.query("max_tokens"));
    const budget = trimToTokenBudget(projected, Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 0);
    return { items: budget.items, truncated: budget.truncated, estimated_tokens: budget.estimated_tokens };
  }

  /**
   * Add the insight columns on first use.
   *
   * `wrangler d1 migrations apply` needs the D1 permission, which a deploy-only token does not
   * have; the Worker adds these columns itself the first time an insight is stored (the same
   * on-demand pattern as the human-auth tables). Every statement is idempotent in effect: a
   * column that already exists raises and is ignored.
   */

export { weakEtagOf, respondJsonWithEtag, shapePage };
