/**
 * The note pane: the header strip (author, version, folder, and the five buttons a person uses
 * most), the markdown body or the editor, the conflict/diff banner, the outline rail, and the
 * discussion underneath.
 *
 * Everything that talks to the server (save, pin, archive, insight, share, history, delete) is a
 * callback: this module draws the note and reports presses, the workspace owns the state.
 */

import type {
  ClipboardEvent as ReactClipboardEvent,
  Dispatch,
  DragEvent as ReactDragEvent,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, Check, Code2, Copy, Folder, History, Pencil, Pin, Share2, Sparkles, Trash2 } from "lucide-react";
import { createTranslator } from "../i18n";
import type { Locale } from "../i18n";
import { actorKind } from "../lib/actor";
import { useDraftText } from "../lib/draft-store";
import { formatStamp } from "../lib/note-utils";
import { markdownToHtml } from "../lib/html-sandbox-core";
import { lineDiff } from "../lib/diff";
import type { EditorKind } from "../lib/editor";
import { MarkdownView } from "../lib/markdown";
import { MarkdownToolbar, type ToolbarAction } from "../lib/markdown-toolbar";
import type { CommentRow, MemoDetail, ViewScope } from "../types";
import { CommentsSection } from "./CommentsSection";

/** Labels for the sandboxed HTML preview, shared by every markdown surface in this screen. */
const HTML_LABELS = (t: (key: string) => string) => ({
  label: t("html.label"),
  copy: t("html.copy"),
  copied: t("html.copied"),
  preview: t("html.preview"),
  source: t("html.source"),
});

export type EditConflict = {
  draft: string;
  latest: string;
  folderMine: string;
  folderTheirs: string;
};

export interface NoteDetailProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  detail: MemoDetail;
  demoMode: boolean;
  readOnly: boolean;
  blobEnabled: boolean;
  detailBodyPending: boolean;
  detailPreview: { title: string; summary: string } | null;
  detailError: "notfound" | "error" | null;

  copied: boolean;
  setCopied: Dispatch<SetStateAction<boolean>>;
  copyText: (text: string) => Promise<boolean>;
  setMemoFlag: (field: "pinned" | "status") => void;
  openDetail: (id: string) => void;
  openShare: () => void;
  openHistory: () => void;
  handleInsight: () => void;
  insightLoading: boolean;
  insightMd: string;
  /** The version the shown insight describes; older than `detail.version` means it is stale. */
  insightVersion: number | null;
  insightUpdatedAt: string | null;
  setDeleteOpen: Dispatch<SetStateAction<boolean>>;

  editing: boolean;
  setEditing: Dispatch<SetStateAction<boolean>>;
  // The editor's text subscribes to `lib/draft-store` itself: a keystroke in a long note must
  // not re-render the shell around it (it used to be state at the `App` root).
  editFolder: string;
  setEditFolder: Dispatch<SetStateAction<string>>;
  setEditFolderBase: Dispatch<SetStateAction<string>>;
  editSaving: boolean;
  editError: string | null;
  setEditError: Dispatch<SetStateAction<string | null>>;
  editConflict: EditConflict | null;
  setEditConflict: Dispatch<SetStateAction<EditConflict | null>>;
  editorTab: "write" | "preview";
  setEditorTab: Dispatch<SetStateAction<"write" | "preview">>;
  editorFull: boolean;
  setEditorFull: Dispatch<SetStateAction<boolean>>;
  keepOriginal: boolean;
  setKeepOriginal: Dispatch<SetStateAction<boolean>>;
  /** Set when "edit" was pressed before the body landed; the editor opens when it does. */
  editAfterLoadRef: MutableRefObject<string | null>;
  handleSaveEdit: () => void;
  reloadLatestEdit: () => void;
  handleEditorPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  handleEditorDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  runToolbarAction: (kind: EditorKind, action: ToolbarAction) => void;
  pickEditorFile: (kind: EditorKind) => void;
  showToast: (message: string) => void;

  detailPaneRef: RefObject<HTMLDivElement>;
  detailContentRef: RefObject<HTMLDivElement>;
  headings: string[];
  outlineWidth: number;
  setOutlineWidth: Dispatch<SetStateAction<number>>;
  mainRef: RefObject<HTMLElement>;

  handleWikiClick: (title: string) => void;
  toggleTaskAt: (taskIndex: number) => void;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
  setDocPreview: Dispatch<SetStateAction<{ url: string; name: string } | null>>;
  setFolderFilter: (folder: string | null) => void;
  setScope: (scope: ViewScope) => void;
  closeDetail: () => void;
  loadList: (
    q?: string,
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null },
  ) => void;
  search: string;

  detailId: string | null;
  loadComments: (memoId: string) => void;
  comments: CommentRow[];
  commentsLoading: boolean;
  commentsError: boolean;
  commentsFadeRef: RefObject<HTMLDivElement>;
  commentDraft: string;
  setCommentDraft: Dispatch<SetStateAction<string>>;
  commentBusy: boolean;
  postComment: () => void;
  attachCommentFiles: (files: FileList | null | undefined) => void;
  commentAttachBusy: boolean;
  commentDropHot: boolean;
  setCommentDropHot: Dispatch<SetStateAction<boolean>>;
  commentFileRef: RefObject<HTMLInputElement>;
  commentImages: string[];
  setCommentImages: Dispatch<SetStateAction<string[]>>;
  editRef: RefObject<HTMLTextAreaElement>;
}

export function NoteDetail({
  t,
  locale,
  detail,
  demoMode,
  readOnly,
  blobEnabled,
  detailBodyPending,
  detailPreview,
  detailError,
  copied,
  setCopied,
  copyText,
  setMemoFlag,
  openDetail,
  openShare,
  openHistory,
  handleInsight,
  insightLoading,
  insightMd,
  insightVersion,
  insightUpdatedAt,
  setDeleteOpen,
  editing,
  setEditing,
  editFolder,
  setEditFolder,
  setEditFolderBase,
  editSaving,
  editError,
  setEditError,
  editConflict,
  setEditConflict,
  editorTab,
  setEditorTab,
  editorFull,
  setEditorFull,
  keepOriginal,
  setKeepOriginal,
  editAfterLoadRef,
  handleSaveEdit,
  reloadLatestEdit,
  handleEditorPaste,
  handleEditorDrop,
  runToolbarAction,
  pickEditorFile,
  showToast,
  detailPaneRef,
  detailContentRef,
  headings,
  outlineWidth,
  setOutlineWidth,
  mainRef,
  handleWikiClick,
  toggleTaskAt,
  setLightbox,
  setDocPreview,
  setFolderFilter,
  setScope,
  closeDetail,
  loadList,
  search,
  detailId,
  loadComments,
  comments,
  commentsLoading,
  commentsError,
  commentsFadeRef,
  commentDraft,
  setCommentDraft,
  commentBusy,
  postComment,
  attachCommentFiles,
  commentAttachBusy,
  commentDropHot,
  setCommentDropHot,
  commentFileRef,
  commentImages,
  setCommentImages,
  editRef,
}: NoteDetailProps) {
  // Only this editor (and its preview / save button) follows the text being typed.
  const [editDraft, setEditDraft] = useDraftText("edit");
  // The inline editor is exactly as tall as the note it holds: a 31 KB note opened into a
  // fixed 280 px window with its own scrollbar, and a two-line note got the same box. The
  // height follows `scrollHeight` (measured after `height:auto`, so shrinking works too)
  // while the box is inline; the full-screen editor keeps its flex height. Keystrokes are
  // batched into one animation frame so typing in a long note never pays a layout per key.
  const editHeightFrame = useRef<number | null>(null);
  const syncEditHeight = () => {
    const el = editRef.current;
    if (!el) return;
    if (editorFull) {
      el.style.height = "";
      return;
    }
    // Measure without the floor: `scrollHeight` cannot go below the box the floor gives it.
    const previousMin = el.style.minHeight;
    el.style.height = "auto";
    el.style.minHeight = "0px";
    const border = Math.max(0, el.offsetHeight - el.clientHeight);
    const content = el.scrollHeight + border;
    el.style.minHeight = previousMin;
    el.style.height = `${content}px`;
  };
  const queueEditHeight = () => {
    if (typeof requestAnimationFrame !== "function") return;
    if (editHeightFrame.current !== null) cancelAnimationFrame(editHeightFrame.current);
    editHeightFrame.current = requestAnimationFrame(() => {
      editHeightFrame.current = null;
      syncEditHeight();
    });
  };
  // Before paint when the editor opens (or the writer switches tabs), so the box never flashes
  // at its default height; then once per frame while the text changes.
  useLayoutEffect(() => {
    if (!editing || editorTab !== "write") return;
    syncEditHeight();
    return () => {
      if (editHeightFrame.current !== null) {
        cancelAnimationFrame(editHeightFrame.current);
        editHeightFrame.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, editorFull, editorTab]);
  useEffect(() => {
    if (editing && editorTab === "write") queueEditHeight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editDraft]);
  // A read-only account (the demo, or a read token) sees the note and no write affordances.
  const writeLocked = demoMode || readOnly;
  return (
            <div className="mx-auto flex max-w-5xl gap-0" ref={detailPaneRef} data-sn2="detail-pane">
              <div
                className="min-w-0 flex-1 rounded-2xl border p-4 sm:p-6"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div
                  className="mb-4 flex flex-col gap-2 border-b pb-3 sm:flex-row sm:items-center sm:justify-between"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs" style={{ color: "var(--muted)" }}>
                    <span className="shrink-0 whitespace-nowrap">
                      {actorKind(detail.last_actor, detail.actor_kind) === "agent" ? "🤖" : "👤"} {detail.last_actor} · v{detail.version}
                    </span>
                    {detail.folder ? (
                      <button
                        type="button"
                        onClick={() => {
                          setFolderFilter(detail.folder);
                          setScope("all");
                          closeDetail();
                          void loadList(search, { scope: "all", folder: detail.folder });
                        }}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[12px] hover:opacity-80"
                        style={{ borderColor: "var(--border)" }}
                        title={t("note.folder")}
                      >
                        <Folder className="size-3" /> {detail.folder}
                      </button>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-nowrap items-center justify-start gap-1 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible">
                    {/* 사람이 가장 자주 쓰는 다섯 개를 왼쪽부터: 고정 → 복사 → 수정 → 삭제 → 공유 */}
                    <button
                      type="button"
                      onClick={() => void setMemoFlag("pinned")}
                      disabled={writeLocked}
                      aria-pressed={detail.pinned}
                      aria-label={detail.pinned ? t("note.unpin") : t("note.pin")}
                      title={detail.pinned ? t("note.unpin") : t("note.pin")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                      style={
                        detail.pinned
                          ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)", borderColor: "var(--accent)" }
                          : { color: "var(--muted)" }
                      }
                    >
                      {detail.pinned ? <Pin className="size-4" fill="currentColor" /> : <Pin className="size-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyText(detail.content_md);
                        setCopied(ok);
                        if (!ok) showToast(t("note.copyFailed"));
                        else window.setTimeout(() => setCopied(false), 1500);
                      }}
                      disabled={detailBodyPending}
                      aria-label={copied ? t("note.copied") : t("note.copy")}
                      title={copied ? t("note.copied") : t("note.copy")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-progress disabled:opacity-45"
                      style={{ color: "var(--muted)" }}
                    >
                      {copied ? <Check className="size-4 text-[var(--success-text)]" /> : <Copy className="size-4" />}
                    </button>
                    {/* Blog draft: the note as an HTML fragment a Tistory/WordPress editor accepts. */}
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyText(markdownToHtml(detail.content_md));
                        showToast(ok ? t("note.copyHtmlDone") : t("note.copyFailed"));
                      }}
                      disabled={detailBodyPending}
                      aria-label={t("note.copyHtml")}
                      title={t("note.copyHtml")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-progress disabled:opacity-45"
                      style={{ color: "var(--muted)" }}
                    >
                      <Code2 className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        // A pending body: the text lands in a moment, then the editor opens on it.
                        if (detailBodyPending) {
                          editAfterLoadRef.current = detail.id;
                          return;
                        }
                        setEditDraft(detail.content_md);
                        setEditFolder(detail.folder ?? "");
                        setEditFolderBase(detail.folder ?? "");
                        setEditorTab("write");
                        setEditError(null);
                        setEditConflict(null);
                        setEditing((v) => !v);
                      }}
                      disabled={writeLocked}
                      aria-pressed={editing}
                      aria-label={t("note.edit")}
                      title={writeLocked ? t("note.editDemoNote") : t("note.edit")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                      style={editing ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" } : { color: "var(--muted)" }}
                    >
                      <Pencil className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void openShare()}
                      aria-label={t("share.button")}
                      title={t("share.button")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)]"
                      style={{ color: "var(--muted)" }}
                    >
                      <Share2 className="size-4" />
                    </button>
                    <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border)]" />
                    {/* 관리용 보조 도구: 보관 · 기록 · AI 인사이트 */}
                    <button
                      type="button"
                      onClick={() => void setMemoFlag("status")}
                      disabled={writeLocked}
                      aria-pressed={detail.status === "archived"}
                      aria-label={detail.status === "archived" ? t("note.unarchive") : t("note.archive")}
                      title={detail.status === "archived" ? t("note.unarchive") : t("note.archive")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                      style={
                        detail.status === "archived"
                          ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)", borderColor: "var(--accent)" }
                          : { color: "var(--muted)" }
                      }
                    >
                      <Archive className="size-4" fill={detail.status === "archived" ? "currentColor" : "none"} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void openHistory()}
                      aria-label={t("history.title")}
                      title={t("history.title")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)]"
                      style={{ color: "var(--muted)" }}
                    >
                      <History className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={handleInsight}
                      disabled={writeLocked || insightLoading || detailBodyPending}
                      aria-label={t("note.insightRun")}
                      title={demoMode ? t("note.insightDemoNote") : t("note.insightRun")}
                      className="stitch-btn h-11 w-11 shrink-0 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--accent-soft)] disabled:opacity-50 disabled:hover:bg-transparent"
                      style={{ color: "var(--accent-soft-text)" }}
                    >
                      <Sparkles className="size-4" />
                    </button>
                    <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border)]" />
                    {/* 삭제는 파괴 동작이라 편집 옆이 아니라 행 끝에 따로 둔다(오탭 방지). */}
                    <button
                      type="button"
                      onClick={() => setDeleteOpen(true)}
                      disabled={writeLocked}
                      aria-label={t("note.delete")}
                      title={writeLocked ? t("note.deleteDemoNote") : t("note.delete")}
                      className="stitch-btn ml-2 h-11 w-11 shrink-0 justify-center border border-transparent p-0 text-[var(--error-text)] transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:text-[var(--muted)] disabled:opacity-45 disabled:hover:bg-transparent"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                </div>

                {detailError === "error" && (
                  // A cached note still reads fine when the revalidation could not reach D1 — say so
                  // quietly instead of pretending the text on screen is the newest one.
                  <div
                    className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--muted)" }}
                    role="status"
                  >
                    <span>{t("error.loadFailed")}</span>
                    <button
                      type="button"
                      onClick={() => void openDetail(detail.id)}
                      className="stitch-btn h-7 px-2.5 text-[12px]"
                      style={{ backgroundColor: "var(--surface)", color: "var(--text)" }}
                    >
                      {t("common.retry")}
                    </button>
                  </div>
                )}

                {insightMd && (
                  <div
                    className="mb-5 rounded-xl border p-3.5"
                    style={{
                      backgroundColor: "var(--surface-2)",
                      borderColor: insightVersion !== null && detail.version > insightVersion ? "var(--accent)" : "var(--border)",
                    }}
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold" style={{ color: "var(--accent)" }}>
                        ✨ {t("note.insight")}
                        {insightVersion !== null && (
                          <span className="ml-1.5 font-normal" style={{ color: "var(--muted)" }}>
                            v{insightVersion}
                          </span>
                        )}
                      </span>
                      {/* An insight describes the body it was generated from. A later edit does
                          not delete it — the panel says so and offers one press to refresh. */}
                      {insightVersion !== null && detail.version > insightVersion && (
                        <span className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--muted)" }}>
                          {t("note.insightStale")}
                          <button
                            type="button"
                            onClick={() => void handleInsight()}
                            disabled={writeLocked || insightLoading}
                            className="stitch-btn h-7 px-2 text-[11px] font-semibold disabled:opacity-45"
                            style={{ backgroundColor: "var(--surface)", color: "var(--accent-soft-text)" }}
                          >
                            {insightLoading ? t("common.loadingMore") : t("note.insightRegenerate")}
                          </button>
                        </span>
                      )}
                    </div>
                    <MarkdownView
                      content={insightMd}
                      onWikiClick={handleWikiClick}
                      externalImageLabel={t("image.loadExternal")}
                      htmlLabels={HTML_LABELS(t)}
                    />
                    {insightUpdatedAt && (
                      <p className="mt-1 text-[11px]" style={{ color: "var(--muted)" }}>
                        {formatStamp(insightUpdatedAt, locale)}
                      </p>
                    )}
                  </div>
                )}

                {editing ? (
                  <div
                    className={
                      editorFull
                        ? "fixed inset-0 z-40 flex flex-col gap-3 overflow-y-auto bg-[var(--bg)] p-3 sm:p-4"
                        : "flex flex-col gap-3"
                    }
                  >
                    {editError && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed"
                        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--accent)", color: "var(--fg)" }}
                      >
                        <span className="min-w-0 flex-1">⚠ {editError}</span>
                        <button
                          type="button"
                          onClick={() => void reloadLatestEdit()}
                          className="stitch-btn h-8 shrink-0 px-3 text-xs"
                          style={{ backgroundColor: "var(--bg)" }}
                        >
                          {t("note.reloadLatest")}
                        </button>
                      </div>
                    )}
                    {editConflict && (
                      <div
                        role="group"
                        aria-label={t("note.conflictTitle")}
                        className="rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed"
                        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--accent)" }}
                      >
                        <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
                          <span className="font-bold">{t("note.conflictTitle")}</span>
                          <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                            {t("note.conflictHint")}
                          </span>
                        </div>
                        {editConflict.folderMine.trim() !== editConflict.folderTheirs.trim() && (
                          <p className="mb-1.5 text-[12px]" style={{ color: "var(--muted)" }}>
                            {t("note.conflictFolder")}: {t("note.conflictMine")}{" "}
                            <code>{editConflict.folderMine.trim() || "—"}</code> · {t("note.conflictTheirs")}{" "}
                            <code>{editConflict.folderTheirs.trim() || "—"}</code>
                          </p>
                        )}
                        <div className="mb-1 flex flex-wrap items-center gap-2 text-[12px]" style={{ color: "var(--muted)" }}>
                          <span style={{ color: "var(--error-text)" }}>− {t("note.conflictMine")}</span>
                          <span style={{ color: "var(--success-text)" }}>+ {t("note.conflictTheirs")}</span>
                        </div>
                        <div
                          className="max-h-40 overflow-y-auto rounded-lg border p-2 font-mono text-[12px] leading-relaxed"
                          style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
                        >
                          {lineDiff(editConflict.draft, editConflict.latest).map((row, idx) => (
                            <div
                              key={idx}
                              className="whitespace-pre-wrap px-1"
                              style={{
                                backgroundColor:
                                  row.type === "add"
                                    ? "rgba(52, 211, 153, 0.14)"
                                    : row.type === "del"
                                      ? "rgba(248, 113, 113, 0.14)"
                                      : undefined,
                                color: row.type === "add" ? "var(--success-text)" : row.type === "del" ? "var(--error-text)" : "var(--muted)",
                              }}
                            >
                              {`${row.type === "add" ? "+ " : row.type === "del" ? "- " : "  "}${row.text}`}
                            </div>
                          ))}
                        </div>
                        <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              // Put the user's own words back into the editor; the latest version is
                              // already the base, so the next save is a normal edit on top of it.
                              setEditDraft(editConflict.draft);
                              if (editConflict.folderMine.trim() !== editConflict.folderTheirs.trim()) {
                                setEditFolder(editConflict.folderMine);
                                setEditFolderBase(editConflict.folderTheirs);
                              }
                              setEditConflict(null);
                              showToast(t("note.conflictRestored"));
                            }}
                            className="stitch-btn h-8 px-3 text-xs text-white"
                            style={{ backgroundColor: "var(--accent)" }}
                          >
                            {t("note.conflictUseMine")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              // Replace means replace: the editor now holds the winning text.
                              setEditDraft(editConflict.latest);
                              if (editConflict.folderMine.trim() !== editConflict.folderTheirs.trim()) {
                                setEditFolder(editConflict.folderTheirs);
                                setEditFolderBase(editConflict.folderTheirs);
                              }
                              setEditConflict(null);
                              setEditError(null);
                            }}
                            className="stitch-btn h-8 px-3 text-xs"
                            style={{ backgroundColor: "var(--bg)" }}
                          >
                            {t("note.conflictUseTheirs")}
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="flex items-center gap-1.5">
                      <div
                        role="group"
                        aria-label={t("editor.mode")}
                        className="flex h-9 items-center gap-0.5 rounded-lg p-0.5"
                        style={{ backgroundColor: "var(--surface-2)" }}
                      >
                        {(["write", "preview"] as const).map((tab) => (
                          <button
                            key={tab}
                            type="button"
                            aria-pressed={editorTab === tab}
                            onClick={() => setEditorTab(tab)}
                            // Same filled pill as the composer: no border inside a bordered box.
                            className="h-8 rounded-md px-3 text-[12px] font-medium transition-colors"
                            style={
                              editorTab === tab
                                ? { backgroundColor: "var(--surface)", color: "var(--accent-soft-text)", boxShadow: "0 1px 2px rgba(0,0,0,0.18)" }
                                : { color: "var(--muted)" }
                            }
                          >
                            {tab === "write" ? t("editor.write") : t("editor.preview")}
                          </button>
                        ))}
                      </div>
                      <input
                        value={editFolder}
                        onChange={(e) => setEditFolder(e.target.value)}
                        placeholder={t("note.folderPlaceholder")}
                        aria-label={t("note.folderPlaceholder")}
                        className="h-8 min-w-0 flex-1 rounded-lg border px-2 text-[12px] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
                        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                      />
                      <label
                        className="ml-auto flex shrink-0 cursor-pointer items-center gap-1 text-[12px]"
                        style={{ color: "var(--muted)" }}
                        title={t("img.keepOriginalHint")}
                      >
                        <input
                          type="checkbox"
                          checked={keepOriginal}
                          onChange={(e) => setKeepOriginal(e.target.checked)}
                          className="size-3.5 cursor-pointer accent-[var(--accent)]"
                        />
                        {t("img.keepOriginal")}
                      </label>
                    </div>
                    {editorTab === "write" ? (
                      <textarea
                        ref={editRef}
                        rows={editorFull ? 24 : 4}
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onPaste={(e) => void handleEditorPaste("edit", e)}
                        onDrop={(e) => void handleEditorDrop("edit", e)}
                        className={`w-full rounded-xl border p-3 font-mono text-[13px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                          editorFull ? "min-h-0 flex-1 resize-none overflow-y-auto" : "resize-none overflow-hidden"
                        }`}
                        style={{
                          backgroundColor: "var(--bg)",
                          borderColor: "var(--border)",
                          ...(editorFull ? {} : { minHeight: 140 }),
                        }}
                      />
                    ) : (
                      <div
                        className={`overflow-y-auto rounded-xl border p-3 ${editorFull ? "min-h-0 flex-1" : "min-h-[160px]"}`}
                        style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
                      >
                        {editDraft.trim() ? (
                          <MarkdownView
                            content={editDraft}
                            onWikiClick={handleWikiClick}
                            onImageClick={(src, alt) => setLightbox({ src, alt })}
                            externalImageLabel={t("image.loadExternal")}
                            htmlLabels={HTML_LABELS(t)}
                          />
                        ) : (
                          <span className="text-xs" style={{ color: "var(--muted)" }}>
                            {t("editor.previewEmpty")}
                          </span>
                        )}
                      </div>
                    )}
                    <div className="flex flex-nowrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <MarkdownToolbar
                          t={t}
                          kind="edit"
                          full={editorFull}
                          demoMode={demoMode}
                          blobEnabled={blobEnabled}
                          onToggleFull={() => setEditorFull((v) => !v)}
                          onAction={(action) => runToolbarAction("edit", action)}
                          onPickFile={() => pickEditorFile("edit")}
                        />
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(false);
                            setEditError(null);
                            setEditConflict(null);
                          }}
                          className="stitch-btn h-8 px-2.5 text-xs"
                          style={{ backgroundColor: "var(--surface-2)" }}
                        >
                          {t("note.cancel")}
                        </button>
                        <button
                          type="button"
                          disabled={editSaving || !editDraft.trim() || editConflict !== null}
                          onClick={() => void handleSaveEdit()}
                          title={editConflict ? t("note.conflictHint") : undefined}
                          className="stitch-btn h-8 px-3.5 text-xs text-white disabled:opacity-45"
                          style={{ backgroundColor: "var(--accent)" }}
                        >
                          {t("note.editSave")}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : detailBodyPending ? (
                  // The note is already open (title, author, folder, version at 0ms); only its text
                  // is on the way. Show what the list knew — title and L0 summary — over a quiet
                  // skeleton, so nothing on this screen looks like a "loading page".
                  <div ref={detailContentRef} aria-busy="true" aria-live="polite">
                    <h1 className="mt-1 text-xl font-bold">{detail.title}</h1>
                    {detailPreview?.summary ? (
                      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
                        {detailPreview.summary}
                      </p>
                    ) : null}
                    <div className="mt-4 flex flex-col gap-2.5" aria-hidden="true">
                      {[94, 78, 88, 64, 36].map((width, i) => (
                        <div key={i} className="sn2-skeleton h-3 rounded-full" style={{ width: `${width}%` }} />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div ref={detailContentRef}>
                    <MarkdownView
                      content={detail.content_md}
                      onWikiClick={handleWikiClick}
                      onToggleTask={demoMode ? undefined : toggleTaskAt}
                      onImageClick={(src, alt) => setLightbox({ src, alt })}
                      onFileClick={(url, name) => setDocPreview({ url, name })}
                      taskLabel={t("checklist.toggle")}
                      externalImageLabel={t("image.loadExternal")}
                      mermaidErrorLabel={t("mermaid.error")}
                      htmlLabels={HTML_LABELS(t)}
                    />
                  </div>
                )}

                <CommentsSection
                  t={t}
                  locale={locale}
                  detailId={detailId}
                  comments={comments}
                  commentsLoading={commentsLoading}
                  commentsError={commentsError}
                  commentsFadeRef={commentsFadeRef}
                  loadComments={loadComments}
                  demoMode={demoMode}
                  commentDraft={commentDraft}
                  setCommentDraft={setCommentDraft}
                  commentBusy={commentBusy}
                  postComment={postComment}
                  attachCommentFiles={attachCommentFiles}
                  commentAttachBusy={commentAttachBusy}
                  commentDropHot={commentDropHot}
                  setCommentDropHot={setCommentDropHot}
                  commentFileRef={commentFileRef}
                  commentImages={commentImages}
                  setCommentImages={setCommentImages}
                  setLightbox={setLightbox}
                />
              </div>

              {/* Desktop Draggable Outline Divider */}
              <div
                onMouseDown={(e) => {
                  e.preventDefault();
                  const startX = e.clientX;
                  const startW = outlineWidth;
                  // The closure captured `outlineWidth` from the render that started the drag; the
                  // saved width must be the one the drag actually reached.
                  let latest = startW;
                  const onMove = (mv: MouseEvent) => {
                    const next = Math.min(420, Math.max(160, startW - (mv.clientX - startX)));
                    latest = next;
                    setOutlineWidth(next);
                  };
                  const onUp = () => {
                    localStorage.setItem("sn2.outlineW", String(latest));
                    window.removeEventListener("mousemove", onMove);
                    window.removeEventListener("mouseup", onUp);
                  };
                  window.addEventListener("mousemove", onMove);
                  window.addEventListener("mouseup", onUp);
                }}
                className="hidden w-2 cursor-col-resize items-center justify-center lg:flex"
              >
                <div className="h-12 w-0.5 rounded-full" style={{ backgroundColor: "var(--border)" }} />
              </div>
              <aside
                className="hidden shrink-0 rounded-2xl border p-4 lg:block"
                style={{ width: outlineWidth, backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="mb-2 text-xs font-bold" style={{ color: "var(--muted)" }}>
                  {t("note.outline")}
                </div>
                {headings.length === 0 ? (
                  <div className="text-xs" style={{ color: "var(--muted)" }}>
                    {t("note.noOutline")}
                  </div>
                ) : (
                  <ul className="flex flex-col gap-1 text-xs">
                    {headings.map((h, idx) => (
                      <li key={idx}>
                        <button
                          type="button"
                          onClick={() => {
                            const hs = mainRef.current?.querySelectorAll("h1, h2, h3");
                            if (!hs) return;
                            for (const el of hs) {
                              if ((el.textContent ?? "").trim() === h.trim()) {
                                el.scrollIntoView({ behavior: "smooth", block: "start" });
                                break;
                              }
                            }
                          }}
                          className="w-full truncate rounded px-1.5 py-1 text-left hover:opacity-80"
                          style={{ color: "var(--muted)" }}
                        >
                          {h}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </aside>
            </div>
  );
}

export function PublicNotePage({ token, t }: { token: string; t: ReturnType<typeof createTranslator> }) {
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [note, setNote] = useState<{ title: string; content_md: string; updated_at: string; tags: string[] } | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/v1/public/pages/${encodeURIComponent(token)}`)
      .then((res) => {
        if (res.status === 404) throw new Error("missing");
        if (!res.ok) throw new Error("failed");
        return res.json();
      })
      .then((data) => {
        if (!alive) return;
        setNote(data);
        setState("ready");
      })
      .catch((err: Error) => {
        if (!alive) return;
        setState(err.message === "missing" ? "missing" : "error");
      });
    return () => {
      alive = false;
    };
  }, [token]);

  return (
    <div className="min-h-dvh w-full" style={{ backgroundColor: "var(--bg)", color: "var(--text)" }}>
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b px-4 py-3" style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}>
        <img src="/logo.png" alt="" width={22} height={22} className="size-5.5 rounded-md" />
        <span className="text-[13px] font-bold tracking-wide">{t("app.title")}</span>
        <span className="ml-auto text-[12px]" style={{ color: "var(--muted)" }}>
          {t("share.publicBadge")}
        </span>
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 py-6">
        {state === "loading" && (
          <p className="text-xs" style={{ color: "var(--muted)" }}>{t("common.loadingMore")}</p>
        )}
        {(state === "missing" || state === "error") && (
          <div className="stitch-card px-4 py-10 text-center text-[13px]" style={{ color: "var(--muted)" }}>
            {state === "missing" ? t("share.notFound") : t("error.loadFailed")}
          </div>
        )}
        {state === "ready" && note && (
          <article className="stitch-card p-5">
            <MarkdownView
              content={note.content_md}
              externalImageLabel={t("image.loadExternal")}
              mermaidErrorLabel={t("mermaid.error")}
              htmlLabels={HTML_LABELS(t)}
            />
            {note.tags.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-1.5 border-t pt-3 text-[12px]" style={{ borderColor: "var(--border)", color: "var(--muted)" }}>
                {note.tags.map((tag) => (
                  <span key={tag} className="rounded-full border px-2 py-0.5" style={{ borderColor: "var(--border)" }}>
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </article>
        )}
      </main>
    </div>
  );
}
