/**
 * Pure helpers shared by the workspace: previews, comment parsing, tag/heading extraction,
 * timestamps, the invite hash, the agent onboarding prompt and role labels.
 *
 * Nothing here touches React state or the network, so it can be unit-reasoned about on its own.
 */

import type { createTranslator } from "../i18n";
import type { Locale } from "../i18n";
import type { MemoSummary, Role } from "../types";

type Translator = ReturnType<typeof createTranslator>;

/**
 * Magic invite link: `/#invite=<token>`. Read before React mounts so the secret never
 * stays in the address bar (the hash is history-visible and can end up in a shared link).
 */
export function readInviteToken(): string | null {
  const m = window.location.hash.match(/^#invite=([A-Za-z0-9._~-]{8,256})$/);
  return m ? m[1] : null;
}

/**
 * The L0 summary repeats the note's title at its head — often with a stray `title: "..."` line
 * from the note's frontmatter wedged in, and often not character for character (a title keeps its
 * dots, a summary may drop them). Peel those repetitions off so the preview under a pending title
 * starts at the first real sentence instead of showing the title twice.
 */
export function previewSummary(raw: string, title: string): string {
  let out = raw.trim();
  const t = title.trim();
  const norm = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  const eat = (): boolean => {
    if (!out) return false;
    if (t && out.toLowerCase().startsWith(t.toLowerCase())) {
      out = out.slice(t.length).trim();
      return true;
    }
    const fm = out.match(/^title\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\n]*))/i);
    if (fm) {
      out = out.slice(fm[0].length).trim();
      return true;
    }
    const target = norm(t);
    if (target) {
      let acc = "";
      for (let i = 0; i < out.length; i++) {
        acc += norm(out[i]);
        if (acc.length >= target.length) {
          if (acc.startsWith(target)) {
            out = out.slice(i + 1).trim();
            return true;
          }
          break;
        }
      }
    }
    const junk = out.match(/^[)\]}"'”’:,·\-–—\s]+/);
    if (junk) {
      out = out.slice(junk[0].length).trim();
      return true;
    }
    return false;
  };
  for (let i = 0; i < 5 && eat(); i++) {
    /* eat one repetition at a time */
  }
  return out.length > 220 ? `${out.slice(0, 219)}…` : out;
}

export const COMMENT_IMAGE_RE = /!\[[^\]]*\]\((data:image\/[a-zA-Z0-9.+-]+;base64,[^)\s]+)\)/g;

/** Split a comment into prose and inline images (small photos live in the text as data URIs). */
export function commentParts(content: string): Array<{ kind: "text" | "image"; value: string }> {
  const parts: Array<{ kind: "text" | "image"; value: string }> = [];
  let last = 0;
  COMMENT_IMAGE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMMENT_IMAGE_RE.exec(content))) {
    if (match.index > last) parts.push({ kind: "text", value: content.slice(last, match.index) });
    parts.push({ kind: "image", value: match[1] });
    last = match.index + match[0].length;
  }
  if (last < content.length) parts.push({ kind: "text", value: content.slice(last) });
  return parts.filter((part) => part.kind === "image" || part.value.trim().length > 0);
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The onboarding prompt an owner can paste into any agent (Claude Code, Cursor, Muse, ...). */
export function agentOnboardingPrompt(origin: string, token: string): string {
  return [
    "You are joining a Braidlog workspace as an AI agent.",
    "",
    `Server: ${origin}`,
    `Token: ${token}`,
    "Skill (read this first): skills/braidlog/SKILL.md in the Braidlog project (or ask the owner for it).",
    "",
    "Quick check:",
    `  curl -s "${origin}/api/v1/auth/me" -H "Authorization: Bearer ${token}"`,
    `  curl -s "${origin}/api/v1/query?limit=5" -H "Authorization: Bearer ${token}"`,
    "",
    "Rules:",
    "- Read cheap first: L0 search (GET /api/v1/query), then ?view=outline, then the full note.",
    "- Identity comes from the Bearer token only; never spoof X-Agent-Id.",
    "- Every edit sends expected_version; on ERR|version_conflict re-read, merge and retry.",
    "- Use POST /api/v1/pages/<id>/comments for discussion instead of editing the note body.",
    "- Errors look like ERR|<code>; stop and report rather than guessing.",
  ].join("\n");
}

/** A card summary is reading text, not source: `[[Note]]` shows as `Note`, not brackets. */
export function stripWikiMarks(text: string): string {
  return String(text ?? "").replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_m, title: string, alias?: string) =>
    (alias ?? title).trim(),
  );
}

export function tagsOf(item: MemoSummary): string[] {
  try {
    const parsed = JSON.parse(item.tags_json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function headingsOf(md: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of md.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (m) out.push(m[1].trim());
  }
  return out;
}

/** The Intl locale tag for the reader's language. */
export function localeTag(locale: Locale): string {
  return locale === "ko" ? "ko-KR" : locale === "ja" ? "ja-JP" : locale === "zh" ? "zh-CN" : locale === "es" ? "es-ES" : "en-US";
}

export function formatStamp(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = Date.now();
  const diffMs = now - d.getTime();
  const locTag = localeTag(locale);
  const rtf = new Intl.RelativeTimeFormat(locTag, { numeric: "auto" });
  const diffHours = Math.round(diffMs / 3_600_000);
  if (diffHours < 1) return rtf.format(0, "day");
  if (diffHours < 24) return rtf.format(-diffHours, "hour");
  const diffDays = Math.round(diffMs / 86_400_000);
  if (diffDays < 30) return rtf.format(-diffDays, "day");
  return d.toLocaleDateString(locTag, { month: "short", day: "numeric" });
}

export function roleLabel(role: Role, t: Translator): string {
  return role === "read" ? t("role.read") : role === "write" ? t("role.write") : t("role.admin");
}
