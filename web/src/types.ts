/**
 * Shared shapes and UI constants.
 *
 * Everything here is a description of what the API answers, plus the one list of themes that
 * both the sidebar's account menu and the header menu render. No logic lives in this module.
 */

export interface MemoSummary {
  id: string;
  title: string;
  summary_l0: string;
  tags_json: string;
  version: number;
  last_actor: string;
  actor_kind?: "human" | "agent";
  updated_at: string;
  folder: string;
  pinned: number;
  status: string;
}

export interface MemoDetail {
  id: string;
  title: string;
  content_md: string;
  version: number;
  last_actor: string;
  actor_kind?: "human" | "agent";
  updated_at: string;
  folder: string;
  pinned: boolean;
  status: string;
  /** The stored AI insight for this note, if one was generated (`POST /app/insights`). */
  insight_md?: string | null;
  insight_version?: number | null;
  insight_updated_at?: string | null;
}

/**
 * One answer from `GET /api/v1/pages/:id`: the body, or the reason there is none.
 * `unchanged` is the 304 case — the cached copy is still the newest one.
 */
export type DetailFetch = { detail: MemoDetail | null; status: "ok" | "unchanged" | "notfound" | "error" };
export type CommentsFetch = { rows: CommentRow[] | null; status: "ok" | "error" };

export interface FolderRow {
  folder: string;
  count: number;
  archived: number;
}

export interface ActivityRow {
  id: string;
  actor: string;
  actor_kind?: "human" | "agent";
  action: string;
  memo_id: string;
  title: string;
  version: number | null;
  created_at: string;
  snippet?: string;
}

export type ViewScope = "all" | "pinned" | "archived" | "activity" | "graph";

export type Role = "read" | "write" | "admin";

export interface TokenRow {
  id: string;
  agent_id: string;
  role: Role;
  created_at: string;
  expires_at: string | null;
  expired?: boolean;
}

export interface TrashRow {
  id: string;
  title: string;
  summary_l0: string;
  updated_at: string;
  last_actor: string;
  deleted_at: string | null;
}

export interface HistoryRow {
  id: string;
  version: number;
  content: string | null;
  reason: string;
  actor: string;
  actor_kind?: "human" | "agent";
  created_at: string;
  redacted?: boolean;
}

export interface CommentRow {
  id: string;
  content: string;
  author: string;
  actor_kind?: "human" | "agent";
  created_at: string;
}

/** The theme catalogue: shown in the sidebar account menu and in the header's palette menu. */
export const THEMES = [
  { id: "default", ko: "기본 (Default)", en: "Default" },
  { id: "midnight-indigo", ko: "미드나잇 인디고", en: "Midnight Indigo" },
  { id: "forest-sage", ko: "포레스트 세이지", en: "Forest Sage" },
  { id: "warm-sepia", ko: "웜 세피아", en: "Warm Sepia" },
  { id: "nordic-snow", ko: "노르딕 스노우", en: "Nordic Snow" },
  { id: "rose-quartz", ko: "로즈 쿼츠", en: "Rose Quartz" },
  { id: "aurora-nordic", ko: "오로라 노르딕", en: "Aurora Nordic" },
] as const;
