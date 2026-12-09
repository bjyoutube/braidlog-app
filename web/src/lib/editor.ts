/**
 * Pure cursor/selection helpers behind the Markdown toolbar (composer + inline editor).
 * Kept free of React so the behaviour is unit-testable from the contract suite.
 */

export type EditorKind = "draft" | "edit";

export interface EditResult {
  text: string;
  selStart: number;
  selEnd: number;
}

/** Current line bounds around a caret. */
export function lineBounds(value: string, start: number, end: number) {
  const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  let lineEnd = value.indexOf("\n", end);
  if (lineEnd === -1) lineEnd = value.length;
  return { lineStart, lineEnd };
}

/** `#` button: add or remove one `# ` heading marker on the caret's line. */
export function toggleHeading(value: string, start: number, end: number): EditResult {
  const { lineStart, lineEnd } = lineBounds(value, start, end);
  const line = value.slice(lineStart, lineEnd);
  const existing = /^(#{1,6})\s+/.exec(line);
  const nextLine = existing ? line.slice(existing[0].length) : `# ${line}`;
  const delta = existing ? -existing[0].length : 2;
  return {
    text: value.slice(0, lineStart) + nextLine + value.slice(lineEnd),
    selStart: Math.max(lineStart, start + delta),
    selEnd: Math.max(lineStart, end + delta),
  };
}

/** Bullet / numbered / checklist buttons: prefix every selected line, replacing an existing marker. */
export function prefixLines(value: string, start: number, end: number, marker: (index: number) => string): EditResult {
  const { lineStart, lineEnd } = lineBounds(value, start, end);
  const next = value
    .slice(lineStart, lineEnd)
    .split("\n")
    .map((line, i) => `${marker(i)}${line.replace(/^\s*(?:[-*+]\s+|\d+\.\s+|- \[[ xX]\]\s+)/, "")}`)
    .join("\n");
  return { text: value.slice(0, lineStart) + next + value.slice(lineEnd), selStart: lineStart, selEnd: lineStart + next.length };
}

/** Bold button: wrap the selection, or insert the placeholder word pre-selected. */
export function wrapSelection(
  value: string,
  start: number,
  end: number,
  left: string,
  right: string,
  placeholder: string,
): EditResult {
  const inner = value.slice(start, end) || placeholder;
  return {
    text: value.slice(0, start) + left + inner + right + value.slice(end),
    selStart: start + left.length,
    selEnd: start + left.length + inner.length,
  };
}

/** Plain text insertion at the caret (timestamp, uploaded file link). */
export function insertText(value: string, start: number, end: number, text: string): EditResult {
  return {
    text: value.slice(0, start) + text + value.slice(end),
    selStart: start + text.length,
    selEnd: start + text.length,
  };
}

/** Local `YYYY-MM-DD HH:mm` stamp for the timestamp button. */
export function localStamp(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
}
