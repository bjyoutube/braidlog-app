/**
 * The list side of the workspace: the search bar and its applied-filter chips, the composer
 * (write/preview, folder, image paste and drop), the list/gallery switch, the note cards with
 * drag-to-organise, and the activity feed that replaces them in the activity scope.
 *
 * Cards prefetch on hover/touch/focus so a tap opens at 0ms; the workspace owns the cache, so
 * every card reports "this one is likely next" upward instead of fetching here.
 */

import type { Dispatch, RefObject, SetStateAction } from "react";
import { Activity, Folder, LayoutGrid, List, Pencil, Pin, Search, X } from "lucide-react";
import type { createTranslator, Locale } from "../i18n";
import { actorKind } from "../lib/actor";
import type { EditorKind } from "../lib/editor";
import { NoteComposer } from "./NoteComposer";
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from "react";
import type { ToolbarAction } from "../lib/markdown-toolbar";
import { formatStamp, stripWikiMarks, tagsOf } from "../lib/note-utils";
import type { ActivityRow, MemoSummary, ViewScope } from "../types";

export interface ActivityFeedProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  activityRows: ActivityRow[];
  activityLoading: boolean;
  activityError: boolean;
  loadActivity: () => void;
  openDetail: (id: string) => void;
}

export function ActivityFeed({
  t,
  locale,
  activityRows,
  activityLoading,
  activityError,
  loadActivity,
  openDetail,
}: ActivityFeedProps) {
  return (
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[13px] font-semibold">
                  <Activity className="size-4" /> {t("activity.title")}
                </span>
                <button
                  type="button"
                  onClick={() => void loadActivity()}
                  disabled={activityLoading}
                  className="stitch-btn h-8 px-3 text-[12px]"
                  style={{ backgroundColor: "var(--surface-2)" }}
                >
                  {activityLoading ? t("common.loadingMore") : t("activity.refresh")}
                </button>
              </div>
              {activityError ? (
                <div className="stitch-card flex flex-col items-center gap-2 px-4 py-10 text-center text-[13px]" style={{ color: "var(--muted)" }}>
                  <span>{t("error.loadFailed")}</span>
                  <button
                    type="button"
                    onClick={() => void loadActivity()}
                    className="stitch-btn h-8 px-3 text-xs"
                    style={{ backgroundColor: "var(--surface-2)" }}
                  >
                    {t("common.retry")}
                  </button>
                </div>
              ) : activityRows.length === 0 ? (
                <div className="stitch-card mx-3 px-4 py-10 text-center text-[13px] sm:mx-0" style={{ color: "var(--muted)" }}>
                  {activityLoading ? t("common.loadingMore") : t("activity.empty")}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {activityRows.map((row) => (
                    <button
                      key={`${row.action}-${row.id}`}
                      type="button"
                      onClick={() => void openDetail(row.memo_id)}
                      className="stitch-card flex items-center gap-2.5 p-2.5 text-left hover:opacity-90"
                    >
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-full text-[12px]"
                        style={{ backgroundColor: "var(--surface-2)" }}
                      >
                        {row.action === "comment" ? "💬" : row.action === "delete" ? "🗑" : "✏️"}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col leading-tight">
                        <span className="truncate text-[13px] font-medium">{row.title}</span>
                        <span className="truncate text-[12px]" style={{ color: "var(--muted)" }}>
                          {row.action === "comment"
                            ? `${t("activity.comment")}${row.snippet ? ` · ${row.snippet}` : ""}`
                            : `${t("activity.edit")}${row.version ? ` · v${row.version}` : ""}`}
                        </span>
                      </span>
                      <span
                        className="shrink-0 whitespace-nowrap text-right text-[12px]"
                        style={{ color: "var(--muted)" }}
                      >
                        <span className="block max-w-[84px] truncate sm:max-w-[160px]" title={row.actor}>
                          {actorKind(row.actor, row.actor_kind) === "agent" ? "🤖" : "👤"} {row.actor}
                        </span>
                        <time className="stitch-tabular" dateTime={row.created_at}>
                          {formatStamp(row.created_at, locale)}
                        </time>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
  );
}

export interface NoteFeedProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;

  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  searchText: string;
  setSearchText: Dispatch<SetStateAction<string>>;
  search: string;
  applySearch: (q: string) => void;
  clearSearch: () => void;
  searchRef: RefObject<HTMLInputElement>;

  tagFilter: string | null;
  setTagFilter: Dispatch<SetStateAction<string | null>>;
  folderFilter: string | null;
  selectFolder: (folder: string | null) => void;
  actorFilter: string | null;
  selectActor: (actor: string | null) => void;
  scope: ViewScope;
  applyScope: (next: ViewScope) => void;

  visibleItems: MemoSummary[];
  totalNotes: number;
  viewMode: "list" | "gallery";
  setViewMode: Dispatch<SetStateAction<"list" | "gallery">>;
  listError: "auth" | "error" | null;
  listLoading: boolean;
  items: MemoSummary[];
  loadList: (
    q?: string,
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null },
  ) => void;
  nextCursor: string | null;
  loadingMore: boolean;
  loadMore: () => void;

  draftRef: RefObject<HTMLTextAreaElement>;
  composerFolder: string;
  /** Every folder path in the workspace, offered as autocomplete for the composer. */
  folderPaths: string[];
  setComposerFolder: Dispatch<SetStateAction<string>>;
  composerTab: "write" | "preview";
  setComposerTab: Dispatch<SetStateAction<"write" | "preview">>;
  composerFull: boolean;
  setComposerFull: Dispatch<SetStateAction<boolean>>;
  keepOriginal: boolean;
  setKeepOriginal: Dispatch<SetStateAction<boolean>>;
  uploading: boolean;
  demoMode: boolean;
  readOnly: boolean;
  blobEnabled: boolean;
  submitting: boolean;
  handleCreate: () => void;
  handleEditorPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  handleEditorDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  runToolbarAction: (kind: EditorKind, action: ToolbarAction) => void;
  pickEditorFile: (kind: EditorKind) => void;

  dragMemoId: string | null;
  setDragMemoId: Dispatch<SetStateAction<string | null>>;
  setDropFolder: Dispatch<SetStateAction<string | null>>;
  setDropTrash: Dispatch<SetStateAction<boolean>>;
  openDetail: (id: string) => void;
  openDetailForEdit: (id: string) => void;
  prefetchDetail: (id: string) => void;
  handleWikiClick: (title: string) => void;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
}

export function NoteFeed({
  t,
  locale,
  searchOpen,
  setSearchOpen,
  searchText,
  setSearchText,
  search,
  applySearch,
  clearSearch,
  searchRef,
  tagFilter,
  setTagFilter,
  folderFilter,
  selectFolder,
  actorFilter,
  selectActor,
  scope,
  applyScope,
  visibleItems,
  totalNotes,
  viewMode,
  setViewMode,
  listError,
  listLoading,
  items,
  loadList,
  nextCursor,
  loadingMore,
  loadMore,
  draftRef,
  composerFolder,
  setComposerFolder,
  folderPaths,
  composerTab,
  setComposerTab,
  composerFull,
  setComposerFull,
  keepOriginal,
  setKeepOriginal,
  uploading,
  demoMode,
  readOnly,
  blobEnabled,
  submitting,
  handleCreate,
  handleEditorPaste,
  handleEditorDrop,
  runToolbarAction,
  pickEditorFile,
  dragMemoId,
  setDragMemoId,
  setDropFolder,
  setDropTrash,
  openDetail,
  openDetailForEdit,
  prefetchDetail,
  handleWikiClick,
  setLightbox,
}: NoteFeedProps) {
  // The feed fills the main column: a centered `max-w` left wide empty margins on a desktop, and
  // the memo grid should use whatever width the window (or a narrower sidebar) gives it.
  return (
            <div className="flex w-full flex-col gap-3">
              {/* Search bar */}
              {searchOpen && (
                <div
                  className="stitch-card mx-3 flex h-11 items-center gap-2 px-3 sm:mx-0"
                  style={{ borderColor: search ? "var(--accent)" : undefined }}
                >
                  <Search className="size-4 shrink-0" style={{ color: "var(--muted)" }} />
                  <input
                    ref={searchRef}
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") applySearch(searchText.trim());
                      if (e.key === "Escape") {
                        setSearchOpen(false);
                        clearSearch();
                      }
                    }}
                    placeholder={t("search.placeholder")}
                    className="h-full min-w-0 flex-1 rounded bg-transparent text-[13px] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  />
                  {(searchText || search) && (
                    <button
                      type="button"
                      aria-label={t("search.clear")}
                      onClick={() => {
                        clearSearch();
                        searchRef.current?.focus();
                      }}
                      className="stitch-btn h-8 w-8 shrink-0 hover:opacity-80"
                    >
                      <X className="size-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => applySearch(searchText.trim())}
                    className="stitch-btn h-8 shrink-0 px-3 text-white"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    {locale === "ko" ? "검색" : "Search"}
                  </button>
                </div>
              )}

              {/* Applied filter chips: keyword, tag, folder, actor, scope */}
              {(search || tagFilter || folderFilter !== null || actorFilter || scope !== "all") && (
                <div className="flex flex-wrap items-center gap-1.5 text-[12px]" style={{ color: "var(--muted)" }}>
                  {search && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      “{search}”
                      <button type="button" aria-label={t("search.clear")} onClick={clearSearch} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {tagFilter && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      #{tagFilter}
                      <button
                        type="button"
                        aria-label={t("search.clear")}
                        onClick={() => {
                          // Clearing the chip must clear the server filter too, or the list keeps
                          // showing only that tag while the chip says it is gone.
                          setTagFilter(null);
                          void loadList(search, { tag: null });
                        }}
                        className="hover:opacity-80"
                      >
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {folderFilter !== null && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      <Folder className="size-3" /> {folderFilter === "" ? t("folder.uncategorized") : folderFilter}
                      <button type="button" aria-label={t("search.clear")} onClick={() => selectFolder(null)} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {actorFilter && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      🤖 {actorFilter}
                      <button type="button" aria-label={t("search.clear")} onClick={() => selectActor(null)} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {scope !== "all" && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      {scope === "pinned" ? t("nav.pinned") : t("nav.archived")}
                      <button type="button" aria-label={t("search.clear")} onClick={() => applyScope("all")} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  <span>
                    {visibleItems.length} {t("search.results")}
                  </span>
                </div>
              )}

              {/* A read-only account gets the reason, not a dead editor. */}
              {readOnly && (
                <p className="mx-3 rounded-xl border px-3.5 py-3 text-[12px] sm:mx-0" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)", color: "var(--muted)" }}>
                  {t("demo.readOnly")}
                </p>
              )}
              <NoteComposer
                t={t}
                readOnly={readOnly}
                demoMode={demoMode}
                blobEnabled={blobEnabled}
                uploading={uploading}
                submitting={submitting}
                composerFolder={composerFolder}
                setComposerFolder={setComposerFolder}
                folderPaths={folderPaths}
                composerTab={composerTab}
                setComposerTab={setComposerTab}
                composerFull={composerFull}
                setComposerFull={setComposerFull}
                draftRef={draftRef}
                keepOriginal={keepOriginal}
                setKeepOriginal={setKeepOriginal}
                handleCreate={handleCreate}
                handleEditorPaste={handleEditorPaste}
                handleEditorDrop={handleEditorDrop}
                runToolbarAction={runToolbarAction}
                pickEditorFile={pickEditorFile}
                handleWikiClick={handleWikiClick}
                setLightbox={setLightbox}
              />

              {/* Feed toolbar: count + list/gallery */}
              <div className="mt-1 flex items-center justify-between gap-2 px-3 sm:px-0">
                <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px]" style={{ color: "var(--muted)" }}>
                  {tagFilter
                    ? `#${tagFilter} · ${visibleItems.length} / ${totalNotes}`
                    : search
                      ? `${t("search.applied")} · “${search}”`
                      : listError
                        ? `— / ${totalNotes}`
                        : `${visibleItems.length} / ${totalNotes}`}
                  {listLoading && items.length > 0 && (
                    <span
                      className="inline-block size-3 shrink-0 animate-spin rounded-full border border-current border-t-transparent"
                      role="status"
                      aria-label={t("common.loadingMore")}
                      style={{ opacity: 0.6 }}
                    />
                  )}
                </span>
                <div
                  className="flex h-9 items-center gap-0.5 rounded-lg border p-0.5"
                  style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
                  role="group"
                  aria-label={t("view.mode")}
                >
                  <button
                    type="button"
                    aria-label={t("view.list")}
                    aria-pressed={viewMode === "list"}
                    onClick={() => {
                      setViewMode("list");
                      localStorage.setItem("sn2.view", "list");
                    }}
                    className={`stitch-btn h-full w-9 ${
                      viewMode === "list" ? "stitch-accent-soft" : "hover:opacity-80"
                    }`}
                    style={viewMode === "list" ? undefined : { color: "var(--muted)" }}
                  >
                    <List className="size-[18px]" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("view.gallery")}
                    aria-pressed={viewMode === "gallery"}
                    onClick={() => {
                      setViewMode("gallery");
                      localStorage.setItem("sn2.view", "gallery");
                    }}
                    className={`stitch-btn h-full w-9 ${
                      viewMode === "gallery" ? "stitch-accent-soft" : "hover:opacity-80"
                    }`}
                    style={viewMode === "gallery" ? undefined : { color: "var(--muted)" }}
                  >
                    <LayoutGrid className="size-[18px]" />
                  </button>
                </div>
              </div>

              {/* Notes List / 2-col Mobile Gallery */}
              {listError ? (
                <div
                  role="alert"
                  className="stitch-card flex flex-col items-center gap-3 px-4 py-10 text-center text-[13px]"
                >
                  <span style={{ color: "var(--muted)" }}>
                    {listError === "auth" ? t("error.authRequired") : t("error.loadFailed")}
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadList(search)}
                    className="stitch-btn h-9 px-3 text-xs"
                    style={{ backgroundColor: "var(--surface-2)" }}
                  >
                    {t("common.retry")}
                  </button>
                </div>
              ) : listLoading && items.length === 0 ? (
                <div className="flex flex-col gap-2.5" aria-busy="true" aria-label={t("list.loadingNotes")}>
                  {[0, 1, 2].map((n) => (
                    <div key={n} className="stitch-card animate-pulse p-3.5">
                      <div className="mb-2 h-3 w-1/3 rounded" style={{ backgroundColor: "var(--surface-2)" }} />
                      <div className="mb-2 h-4 w-2/3 rounded" style={{ backgroundColor: "var(--surface-2)" }} />
                      <div className="h-3 w-full rounded" style={{ backgroundColor: "var(--surface-2)" }} />
                    </div>
                  ))}
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="stitch-card mx-3 px-4 py-10 text-center text-[13px] sm:mx-0" style={{ color: "var(--muted)" }}>
                  {tagFilter
                    ? t("empty.filter")
                    : search
                      ? t("empty.search")
                      : scope === "archived"
                        ? t("empty.archived")
                        : scope === "pinned"
                          ? t("empty.pinned")
                          : t("empty.notes")}
                </div>
              ) : (
                <>
                <div
                  className={
                    viewMode === "gallery"
                      // Two columns on a phone: `minmax(270px,1fr)` only fits one column in a
                      // 390px PWA (~366px of content), so gallery looked exactly like the list
                      // (user report "갤러리모드 눌러도 게시판모드에서 안바뀜"). From `sm` up the
                      // cards flow into as many 270px columns as the screen allows.
                      ? "grid grid-cols-2 gap-2.5 [&>*]:min-w-0 sm:gap-3 sm:grid-cols-[repeat(auto-fill,minmax(270px,1fr))]"
                      : "flex flex-col gap-2.5"
                  }
                >
                  {visibleItems.map((item, cardIndex) => {
                    const itemTags = tagsOf(item).slice(0, 2);
                    return (
                      <article
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        draggable
                        onDragStart={(e) => {
                          setDragMemoId(item.id);
                          e.dataTransfer.setData("text/plain", item.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => {
                          setDragMemoId(null);
                          setDropFolder(null);
                          setDropTrash(false);
                        }}
                        ref={(el) => {
                          // Entrance is CSS (`sn2-card-in`, `backwards` fill): it runs once per mount
                          // and leaves no inline transform behind, so the press scale below stays live.
                          if (el && !el.dataset.animated) el.dataset.animated = "1";
                        }}
                        onPointerEnter={() => prefetchDetail(item.id)}
                        onTouchStart={() => prefetchDetail(item.id)}
                        onFocus={() => prefetchDetail(item.id)}
                        onClick={(e) => {
                          // A nested control (edit, tag, expand) handles its own press: a ghost
                          // tap that lands on one must not also open the note behind it.
                          if ((e.target as HTMLElement).closest("button, a, input, select")) return;
                          void openDetail(item.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            void openDetail(item.id);
                          }
                        }}
                        className="stitch-card sn2-card flex cursor-pointer flex-col p-3.5 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        style={{
                          opacity: dragMemoId === item.id ? 0.5 : undefined,
                          animation: `sn2-card-in 260ms cubic-bezier(0.22, 1, 0.36, 1) ${Math.min(cardIndex * 26, 180)}ms backwards`,
                        }}
                      >
                        <div
                          className="mb-2 flex min-w-0 items-center justify-between gap-2 text-xs"
                          style={{ color: "var(--muted)" }}
                        >
                          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                            {Boolean(item.pinned) && (
                              <Pin className="size-3 shrink-0" style={{ color: "var(--accent)" }} aria-label={t("note.pinned")} />
                            )}
                            <time className="stitch-tabular shrink-0" dateTime={item.updated_at}>
                              {formatStamp(item.updated_at, locale)}
                            </time>
                          </span>
                          <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
                            {/* `text-overflow` does nothing on a flex container: the text needs an
                                inner element, or `owner-bootstrap` gets cut mid-word with no “…”. */}
                            <span className="min-w-0 truncate">
                              {item.folder ? `${item.folder} · ` : ""}
                              {actorKind(item.last_actor, item.actor_kind) === "agent" ? "🤖" : "👤"} {item.last_actor} · v{item.version}
                            </span>
                          </span>
                        </div>
                        <h3
                          className={
                            viewMode === "gallery"
                              ? "line-clamp-3 text-[15.5px] font-semibold leading-snug"
                              : "truncate text-[15px] font-semibold"
                          }
                        >
                          {item.title}
                        </h3>
                        <div className="my-2 h-px shrink-0" style={{ backgroundColor: "var(--border)" }} />
                        <p
                          // The card is ~900px wide on a desktop: at 12px that is ~144 characters
                          // a line, well past the readable 45–75. Only the summary is capped; the
                          // title, metadata and actions keep the full width.
                          className="line-clamp-3 max-w-[72ch] text-[12px] leading-relaxed"
                          style={{ color: "var(--muted)" }}
                        >
                          {stripWikiMarks(item.summary_l0)}
                        </p>
                          <div
                            className={
                              viewMode === "gallery"
                                ? // Two columns on a phone leave ~140px for this footer: the tag
                                  // chips and the link share the width better stacked than side by
                                  // side, where the chips collapsed to “#…” and the metadata was cut.
                                  "mt-auto flex flex-col gap-1.5 pt-2.5"
                                : "mt-auto flex items-end justify-between gap-2 pt-2.5"
                            }
                          >
                          <div className="flex min-w-0 flex-wrap gap-1">
                            {itemTags.map((tag) => (
                              // `--muted` on `--surface-2` was 4.09:1 in the default light theme;
                              // the soft accent text token clears AA in every theme.
                              <span
                                key={tag}
                                className="min-w-14 max-w-full truncate rounded-full px-1.5 py-0.5 text-xs"
                                style={{ backgroundColor: "var(--surface-2)", color: "var(--accent-soft-text)" }}
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                          <span
                            className={
                              viewMode === "gallery"
                                ? "flex shrink-0 items-center justify-end gap-1 self-end"
                                : "flex shrink-0 items-center gap-1"
                            }
                          >
                            {/* 수정은 카드에서도 한 번에: 목록에서 바로 편집기로 들어간다. */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void openDetailForEdit(item.id);
                              }}
                              aria-label={t("note.edit")}
                              title={t("note.edit")}
                              className="stitch-btn h-7 w-7 justify-center p-0 hover:bg-[var(--surface-2)]"
                              style={{ color: "var(--muted)" }}
                            >
                              <Pencil className="size-3.5" />
                            </button>
                            <span className="text-xs font-medium" style={{ color: "var(--accent-soft-text)" }}>
                              {t("note.expand")} →
                            </span>
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>
                {nextCursor && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void loadMore();
                    }}
                    disabled={loadingMore}
                    className="stitch-btn mx-3 mt-3 h-10 w-full justify-center text-[13px] font-medium disabled:opacity-60 sm:mx-0"
                    style={{ backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                  >
                    {loadingMore ? t("common.loadingMore") : t("common.loadMore")}
                  </button>
                )}
                </>
              )}
            </div>
  );
}
