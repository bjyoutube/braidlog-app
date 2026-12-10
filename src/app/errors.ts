// The documented wire format (`ERR|<code>`) and the batch-result reader it relies on.
function errText(code: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503) {
  return { body: `ERR|${code}`, status };
}

/**
 * Rows touched by one statement of `storage.batch()`. Both adapters answer a write with the
 * affected-row count (`{ changes }`) and a SELECT with its rows, so a batch can carry the
 * optimistic-lock UPDATE and its conditional snapshot INSERT and still report a 409.
 */
function batchChanges(entry: unknown): number {
  if (entry && typeof entry === "object" && "changes" in (entry as Record<string, unknown>)) {
    const n = (entry as { changes?: unknown }).changes;
    return typeof n === "number" ? n : 0;
  }
  return Array.isArray(entry) ? entry.length : 0;
}

export { errText, batchChanges };
