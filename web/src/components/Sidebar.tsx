/**
 * The navigation column: brand + account menu, workspace stats, the scope links (notes, pinned,
 * archived, activity, graph), the folder tree with drag-to-move, the actor and tag filters, and
 * the trash drop zone.
 *
 * It renders the same tree twice — inline on desktop and inside the mobile drawer — so it takes
 * `onClose` to know which one it is and to shut the drawer after a choice.
 */

import { useMemo } from "react";
import type { Dispatch, DragEvent as ReactDragEvent, ReactNode, SetStateAction } from "react";
import {
  Activity,
  Archive,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  Folder,
  FolderOpen,
  Globe,
  KeyRound,
  LayoutGrid,
  LogOut,
  Network,
  Palette,
  Pin,
  Trash2,
  Upload,
  UserPlus,
  X,
} from "lucide-react";
import type { createTranslator, Locale } from "../i18n";
import { LOCALE_OPTIONS } from "../i18n";
import { roleLabel } from "../lib/note-utils";
import { THEMES } from "../types";
import type { FolderRow, Role, ViewScope } from "../types";

/**
 * Optional support address, baked in at build time (`VITE_SUPPORT_EMAIL`).
 *
 * A build that does not set it renders no mail link, so a public bundle never carries the
 * owner's personal address in its JavaScript.
 */
const SUPPORT_EMAIL = String(
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_SUPPORT_EMAIL ?? "",
).trim();

/** The drag handlers a folder row or the trash zone needs to accept a dropped note card. */
export type DropProps = {
  onDragOver: (e: ReactDragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: ReactDragEvent) => void;
};

export interface SidebarProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  setLocale: (locale: Locale) => void;
  theme: string;
  setTheme: (theme: string) => void;

  accountMenuOpen: boolean;
  setAccountMenuOpen: Dispatch<SetStateAction<boolean>>;
  accountSub: "none" | "lang" | "theme";
  setAccountSub: Dispatch<SetStateAction<"none" | "lang" | "theme">>;

  myName: string | null;
  myRole: Role | null;

  signOut: () => Promise<void>;
  setPwOpen: (open: boolean) => void;
  setPwMsg: (msg: { kind: "ok" | "err"; text: string } | null) => void;
  setPwCurrent: (value: string) => void;
  setPwNext: (value: string) => void;
  setPwConfirm: (value: string) => void;
  openInvite: () => void;
  openTrash: () => void;
  exportObsidian: () => void;
  setImportOpen: (open: boolean) => void;

  workspaceTotal: number | null;
  totalNotes: number;
  agentCount: number;
  humanCount: number;
  allTags: string[];
  tagCounts: Map<string, number>;

  scope: ViewScope;
  selectedId: string | null;
  closeDetail: () => void;
  setSearch: (value: string) => void;
  setSearchText: (value: string) => void;
  setTagFilter: (tag: string | null) => void;
  setFolderFilter: (folder: string | null) => void;
  setActorFilter: (actor: string | null) => void;
  setScope: (scope: ViewScope) => void;
  loadList: (
    q?: string,
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null },
  ) => void;
  applyScope: (next: ViewScope) => void;
  openStats: () => void;
  /** Opens the viewer-test page in the shell (a route, but reached without a page reload). */
  openViewerTest?: () => void;
  /** Leaving the stats screen when another list is chosen (it is a screen, not a modal). */
  setStatsOpen?: (open: boolean) => void;
  /** True while the stats screen owns the main column, so no list row claims the highlight. */
  statsOpen?: boolean;

  folders: FolderRow[];
  folderPaths: string[];
  /** False until the first folder answer lands, so the empty copy never flashes while loading. */
  foldersLoaded?: boolean;
  folderFilter: string | null;
  selectFolder: (folder: string | null) => void;
  collapsedFolders: string[];
  toggleFolderCollapse: (path: string) => void;
  dropTargetProps: (folder: string | null) => DropProps;
  dropFolder: string | null;
  dragMemoId: string | null;

  actorOptions: Array<{ name: string; kind: "human" | "agent" }>;
  actorFilter: string | null;
  selectActor: (actor: string | null) => void;

  tagFilter: string | null;
  toggleTag: (tag: string) => void;

  trashDropProps: DropProps;
  dropTrash: boolean;

  onClose?: () => void;
}

export function Sidebar({
  t,
  locale,
  setLocale,
  theme,
  setTheme,
  accountMenuOpen,
  setAccountMenuOpen,
  accountSub,
  setAccountSub,
  myName,
  myRole,
  signOut,
  setPwOpen,
  setPwMsg,
  setPwCurrent,
  setPwNext,
  setPwConfirm,
  openInvite,
  openTrash,
  exportObsidian,
  setImportOpen,
  workspaceTotal,
  totalNotes,
  agentCount,
  humanCount,
  allTags,
  tagCounts,
  scope,
  selectedId,
  closeDetail,
  setSearch,
  setSearchText,
  setTagFilter,
  setFolderFilter,
  setActorFilter,
  setScope,
  loadList,
  applyScope,
  openStats,
  statsOpen,
  openViewerTest,
  setStatsOpen,
  folders,
  folderPaths,
  foldersLoaded,
  folderFilter,
  selectFolder,
  collapsedFolders,
  toggleFolderCollapse,
  dropTargetProps,
  dropFolder,
  dragMemoId,
  actorOptions,
  actorFilter,
  selectActor,
  tagFilter,
  toggleTag,
  trashDropProps,
  dropTrash,
  onClose,
}: SidebarProps) {
  // Folder tree: `paths` already carries every ancestor, so a folder with no direct note
  // still renders as a clickable node.
  const folderChildren = useMemo(() => {
    const counts = new Map<string, FolderRow>();
    for (const row of folders) counts.set(row.folder, row);
    const children = new Map<string, string[]>();
    for (const path of folderPaths) {
      if (!path) continue;
      const cut = path.lastIndexOf("/");
      const parent = cut === -1 ? "" : path.slice(0, cut);
      const list = children.get(parent);
      if (list) list.push(path);
      else children.set(parent, [path]);
    }
    for (const list of children.values()) list.sort((a, b) => a.localeCompare(b));
    return { children, counts };
  }, [folders, folderPaths]);

  const renderFolderNodes = (parent: string, depth: number, onClose?: () => void): ReactNode =>
    (folderChildren.children.get(parent) ?? []).map((path) => {
      const label = path.slice(path.lastIndexOf("/") + 1);
      const row = folderChildren.counts.get(path);
      const hasChildren = (folderChildren.children.get(path) ?? []).length > 0;
      const collapsed = collapsedFolders.includes(path);
      const active = folderFilter === path;
      const hot = dropFolder === path && dragMemoId !== null;
      return (
        <div key={path} className="flex flex-col">
          <div
            {...dropTargetProps(path)}
            className={`flex min-h-11 items-center gap-1 rounded-lg pr-1 transition-colors md:min-h-8 ${
              hot ? "ring-1 ring-[var(--accent)]" : ""
            } ${active ? "stitch-accent-soft" : "hover:bg-white/5"}`}
            style={{ paddingLeft: 4 + depth * 10, backgroundColor: hot ? "var(--accent-soft)" : undefined }}
          >
            <button
              type="button"
              aria-label={collapsed ? t("folder.expand") : t("folder.collapse")}
              onClick={() => (hasChildren ? toggleFolderCollapse(path) : undefined)}
              className={`flex size-5 shrink-0 items-center justify-center ${hasChildren ? "" : "opacity-0"}`}
            >
              <ChevronRight className={`size-3.5 transition-transform ${collapsed ? "" : "rotate-90"}`} />
            </button>
            <button
              type="button"
              onClick={() => {
                selectFolder(path);
                onClose?.();
              }}
              className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-[12.5px] md:py-0.5"
            >
              {hasChildren && !collapsed ? (
                <FolderOpen className="size-3.5 shrink-0 opacity-70" />
              ) : (
                <Folder className="size-3.5 shrink-0 opacity-70" />
              )}
              <span className="truncate">{label}</span>
              {row && row.count > 0 && (
                <span className="stitch-tabular ml-auto shrink-0 text-[12px]" style={{ color: "var(--muted)" }}>
                  {row.count}
                </span>
              )}
            </button>
          </div>
          {hasChildren && !collapsed && (
            // A hairline guide runs down the child block, so the hierarchy reads as a tree
            // instead of a flat indented list.
            <div className="ml-[13px] border-l pl-1.5" style={{ borderColor: "var(--border)" }}>
              {renderFolderNodes(path, depth + 1, onClose)}
            </div>
          )}
        </div>
      );
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0">
        <div className="mb-2 flex items-center gap-2 px-2">
          <img src="/logo.png" alt="" width={24} height={24} className="size-6 shrink-0 rounded-md" />
          <span className="text-[13px] font-bold tracking-wide">{t("app.title")}</span>
        </div>
        <div className="relative mb-2.5 flex items-center justify-between gap-2 px-1">
          <button
            type="button"
            aria-expanded={accountMenuOpen}
            onClick={() => {
              setAccountMenuOpen((v) => !v);
              setAccountSub("none");
            }}
            className="flex min-w-0 items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-white/5"
          >
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[12px] font-bold"
              style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" }}
              aria-hidden="true"
            >
              {(myName ?? t("sidebar.owner")).slice(0, 1).toUpperCase()}
            </span>
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="flex items-center gap-1 text-[13px] font-bold tracking-wide">
                {myName ?? t("sidebar.owner")}
                <ChevronDown className={`size-3.5 opacity-60 transition-transform ${accountMenuOpen ? "rotate-180" : ""}`} />
              </span>
              <span className="truncate text-xs" style={{ color: "var(--muted)" }}>
                {myRole ? roleLabel(myRole, t) : t("app.subtitle")}
              </span>
            </span>
          </button>
          {onClose && (
            <button
              type="button"
              aria-label={t("menu.close")}
              onClick={onClose}
              className="stitch-btn h-9 w-9 hover:opacity-80"
            >
              <X className="size-5" />
            </button>
          )}

          {accountMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setAccountSub("none");
                }}
                aria-hidden="true"
              />
              <div
                role="menu"
                className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-2xl border shadow-2xl"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="flex items-center gap-3 border-b px-4 py-3.5" style={{ borderColor: "var(--border)" }}>
                  <span
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold"
                    style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" }}
                  >
                    {(myName ?? t("sidebar.owner")).slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold">{myName ?? t("sidebar.owner")}</div>
                    <div className="truncate text-xs" style={{ color: "var(--muted)" }}>
                      {myRole ? roleLabel(myRole, t) : t("app.subtitle")}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col p-1.5 text-[13px]">
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setAccountSub("none");
                      setPwMsg(null);
                      setPwCurrent("");
                      setPwNext("");
                      setPwConfirm("");
                      setPwOpen(true);
                    }}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <KeyRound className="size-4 opacity-75" />
                      {t("account.changePassword")}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void signOut()}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <LogOut className="size-4 opacity-75" />
                      {t("account.logout")}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAccountSub((s) => (s === "theme" ? "none" : "theme"))}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <Palette className="size-4 opacity-75" />
                      {t("theme.label")}
                    </span>
                    <span className="flex items-center gap-1 text-xs" style={{ color: "var(--muted)" }}>
                      {THEMES.find((th) => th.id === theme)?.[locale === "ko" ? "ko" : "en"] ?? theme}
                      <ChevronRight className={`size-4 opacity-60 transition-transform ${accountSub === "theme" ? "rotate-90" : ""}`} />
                    </span>
                  </button>
                  {accountSub === "theme" && (
                    <div className="mx-2 mb-1.5 flex flex-col gap-0.5 rounded-xl border p-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}>
                      {THEMES.map((th) => (
                        <button
                          key={th.id}
                          type="button"
                          onClick={() => setTheme(th.id)}
                          className={`flex min-h-11 items-center justify-between rounded-lg px-2.5 text-xs ${
                            theme === th.id ? "stitch-accent-soft font-semibold" : "hover:bg-white/5"
                          }`}
                        >
                          <span>{locale === "ko" ? th.ko : th.en}</span>
                          {theme === th.id && <Check className="size-3.5" />}
                        </button>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setAccountSub((s) => (s === "lang" ? "none" : "lang"))}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <Globe className="size-4 opacity-75" />
                      {t("lang.label")}
                    </span>
                    <span className="flex items-center gap-1 text-xs" style={{ color: "var(--muted)" }}>
                      {LOCALE_OPTIONS.find((o) => o.id === locale)?.label ?? "English"}
                      <ChevronRight className={`size-4 opacity-60 transition-transform ${accountSub === "lang" ? "rotate-90" : ""}`} />
                    </span>
                  </button>
                  {accountSub === "lang" && (
                    <div className="mx-2 mb-1.5 flex flex-col gap-0.5 rounded-xl border p-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}>
                      {LOCALE_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setLocale(opt.id);
                            setAccountSub("none");
                          }}
                          className={`flex min-h-11 items-center justify-between rounded-lg px-2.5 text-xs ${
                            locale === opt.id ? "stitch-accent-soft font-semibold" : "hover:bg-white/5"
                          }`}
                        >
                          <span>{opt.label}</span>
                          {locale === opt.id && <Check className="size-3.5" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-col border-t p-1.5 text-[13px]" style={{ borderColor: "var(--border)" }}>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setAccountSub("none");
                      onClose?.();
                      openInvite();
                    }}
                    className="flex h-10 items-center justify-between gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <UserPlus className="size-4 shrink-0 opacity-75" />
                      <span className="truncate">{t("invite.menu")}</span>
                    </span>
                    {myRole && (
                      <span className="shrink-0 text-[12px]" style={{ color: "var(--muted)" }}>
                        {roleLabel(myRole, t)}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setAccountSub("none");
                      onClose?.();
                      void openTrash();
                    }}
                    className="flex h-10 items-center gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <Trash2 className="size-4 opacity-75" />
                    {t("trash.menu")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onClose?.();
                      void exportObsidian();
                    }}
                    className="flex h-10 items-center gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <Download className="size-4 opacity-75" />
                    {t("nav.export")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onClose?.();
                      setImportOpen(true);
                    }}
                    className="flex h-10 items-center gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <Upload className="size-4 opacity-75" />
                    {t("nav.import")}
                  </button>
                </div>

                <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs" style={{ borderColor: "var(--border)", color: "var(--muted)" }}>
                  <span>Braidlog</span>
                  <span>MIT</span>
                </div>
                <div
                  className="flex items-center gap-2 border-t px-4 py-1.5 text-[12px]"
                  style={{ borderColor: "var(--border)", color: "var(--muted)" }}
                >
                  <a
                    href="https://github.com/aipodobong/braidlog/issues/new"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:underline"
                  >
                    {t("support.bug")}
                  </a>
                  <span aria-hidden="true" className="opacity-40">
                    ·
                  </span>
                  {/* The address comes from the build, not the source: a public bundle must not
                      publish the owner's personal inbox. Unset → no mail link at all. */}
                  {SUPPORT_EMAIL ? (
                    <a href={`mailto:${SUPPORT_EMAIL}`} className="hover:underline">
                      {t("support.email")}
                    </a>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </div>

      </div>
      {/* One scroll column below the header: sections never shrink or clip. */}
      <div className="sidebar-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
        {/* 3-column stats summary */}
        <div
          className="mb-2.5 grid grid-cols-4 overflow-hidden rounded-xl border"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}
        >
          {[
            { value: workspaceTotal ?? totalNotes, label: t("stats.notes") },
            { value: humanCount, label: t("sidebar.owner") },
            { value: agentCount, label: t("stats.agents") },
            { value: allTags.length, label: t("stats.tags") },
          ].map((stat, idx) => (
            <div
              key={stat.label}
              className="flex flex-col items-center justify-center gap-0.5 px-1 py-2"
              style={idx > 0 ? { borderLeft: "1px solid var(--border)" } : undefined}
            >
              <span className="stitch-tabular text-[19px] font-bold leading-none">{stat.value}</span>
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                {stat.label}
              </span>
            </div>
          ))}
        </div>

        <nav className="flex shrink-0 flex-col gap-0.5 text-[13px]">
          {(
            [
              { id: "all" as const, label: t("nav.notes"), icon: <LayoutGrid className="size-[17px]" /> },
              { id: "pinned" as const, label: t("nav.pinned"), icon: <Pin className="size-[17px]" /> },
              { id: "archived" as const, label: t("nav.archived"), icon: <Archive className="size-[17px]" /> },
              { id: "activity" as const, label: t("nav.activity"), icon: <Activity className="size-[17px]" /> },
              { id: "graph" as const, label: t("nav.graph"), icon: <Network className="size-[17px]" /> },
            ]
          ).map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={!selectedId && !statsOpen && scope === entry.id}
              onClick={() => {
                if (selectedId) closeDetail();
                if (entry.id === "all") {
                  // "All notes" is the workspace view: clear every narrowing filter.
                  setStatsOpen?.(false);
                  setSearch("");
                  setSearchText("");
                  setTagFilter(null);
                  setFolderFilter(null);
                  setActorFilter(null);
                  setScope("all");
                  // The tag is part of the request, not just of state: clearing it here and
                  // leaving it out of `loadList` still sent the old tag to the server.
                  void loadList("", { scope: "all", folder: null, actor: null, tag: null });
                } else {
                  applyScope(entry.id);
                }
                onClose?.();
              }}
              className={`flex h-11 items-center gap-2.5 rounded-lg px-2.5 text-left font-medium md:h-8 ${
                !selectedId && !statsOpen && scope === entry.id ? "stitch-accent-soft" : "hover:opacity-80"
              }`}
            >
              {entry.icon} {entry.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={!selectedId && Boolean(statsOpen)}
            onClick={() => {
              onClose?.();
              void openStats();
            }}
            className={`flex h-11 items-center gap-2.5 rounded-lg px-2.5 text-left font-medium md:h-8 ${
              !selectedId && statsOpen ? "stitch-accent-soft" : "hover:opacity-80"
            }`}
          >
            <BarChart3 className="size-[17px]" /> {t("nav.stats")}
          </button>
          <button
            type="button"
            onClick={() => {
              openViewerTest?.();
              onClose?.();
            }}
            className="flex h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left font-medium hover:opacity-80 md:h-8"
            title={t("viewer.testTitle")}
          >
            <Eye className="size-[17px]" /> {t("viewer.testTitle")}
          </button>
        </nav>

        {/* Folder tree — click to filter, chevron to fold. */}
        <div className="mt-3 flex shrink-0 flex-col md:mt-2">
          <div className="mb-1 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
            <span>{t("sidebar.folders")}</span>
            <span className="stitch-tabular text-[12px]">{folderPaths.filter(Boolean).length}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            {/* "All folders" is a view of every folder, not a folder of its own (it used to read
                미분류, which made the five folders below look like its children). It takes the
                same chevron slot as a depth-0 folder so both columns line up. */}
            <button
              type="button"
              aria-pressed={folderFilter === null}
              onClick={() => {
                selectFolder(null);
                onClose?.();
              }}
              className={`flex min-h-11 items-center gap-1 rounded-lg pr-1 text-left text-[12.5px] transition-colors md:min-h-8 md:py-0.5 ${
                folderFilter === null ? "stitch-accent-soft" : "hover:bg-white/5"
              }`}
              style={{ paddingLeft: 4 }}
            >
              <span className="size-5 shrink-0" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 py-1 md:py-0.5">
                <FolderOpen className="size-3.5 shrink-0 opacity-70" />
                <span className="truncate">{t("folder.root")}</span>
                <span className="stitch-tabular ml-auto shrink-0 pr-1 text-[12px]" style={{ color: "var(--muted)" }}>
                  {workspaceTotal ?? totalNotes}
                </span>
              </span>
            </button>
            {renderFolderNodes("", 0, onClose)}
            {folderPaths.filter(Boolean).length === 0 && foldersLoaded && (
              <span className="px-2 py-1 text-[12px]" style={{ color: "var(--muted)" }}>
                {t("folder.empty")}
              </span>
            )}
            {/* Notes that sit in no folder are their own list: a sibling row under a hairline,
                the same icon column as the folders, so it never reads as their parent. */}
            <div className="my-0.5 ml-[13px] border-t" style={{ borderColor: "var(--border)" }} aria-hidden="true" />
            <button
              type="button"
              aria-pressed={folderFilter === ""}
              {...dropTargetProps("")}
              onClick={() => {
                selectFolder("");
                onClose?.();
              }}
              className={`flex min-h-11 items-center gap-1 rounded-lg pr-1 text-left text-[12.5px] transition-colors md:min-h-8 md:py-0.5 ${
                dropFolder === "" && dragMemoId ? "ring-1 ring-[var(--accent)]" : ""
              } ${folderFilter === "" ? "stitch-accent-soft" : "hover:bg-white/5"}`}
              style={{ paddingLeft: 4 }}
            >
              <span className="size-5 shrink-0" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 py-1 md:py-0.5">
                <Folder className="size-3.5 shrink-0 opacity-70" />
                <span className="truncate">{t("folder.uncategorized")}</span>
                {(folderChildren.counts.get("")?.count ?? 0) > 0 && (
                  <span className="stitch-tabular ml-auto shrink-0 pr-1 text-[12px]" style={{ color: "var(--muted)" }}>
                    {folderChildren.counts.get("")?.count}
                  </span>
                )}
              </span>
            </button>
          </div>
        </div>

        {/* Actor filter */}
        {actorOptions.length > 0 && (
          <div className="mt-3 flex shrink-0 flex-col md:mt-2">
            <div className="mb-1 px-1 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
              {t("sidebar.actors")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-pressed={actorFilter === null}
                onClick={() => {
                  selectActor(null);
                  onClose?.();
                }}
                className={`h-9 rounded-full border px-3 text-[12px] ${actorFilter === null ? "stitch-accent-soft" : ""}`}
                style={{ borderColor: "var(--border)" }}
              >
                {t("actor.all")}
              </button>
              {actorOptions.map((actor) => (
                <button
                  key={actor.name}
                  type="button"
                  aria-pressed={actorFilter === actor.name}
                  onClick={() => {
                    const next = actorFilter === actor.name ? null : actor.name;
                    selectActor(next);
                    onClose?.();
                  }}
                  className={`h-9 max-w-full truncate rounded-full border px-3 text-[12px] ${
                    actorFilter === actor.name ? "stitch-accent-soft" : ""
                  }`}
                  style={{ borderColor: "var(--border)" }}
                >
                  {actor.kind === "agent" ? "🤖" : "👤"} {actor.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Tag filter section */}
        <div className="mt-3 flex shrink-0 flex-col md:mt-2">
          <div className="mb-1 px-1 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
            {t("sidebar.tagSection")}
          </div>
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              aria-pressed={tagFilter === null}
              onClick={() => {
                // "All tags" is a list view too: a note that stays open would answer nothing.
                if (selectedId) closeDetail();
                // "All tags" shows everything again: the tag must leave the server query too.
                setTagFilter(null);
                // `undefined` keeps the current search text; only the tag leaves the request.
                void loadList(undefined, { tag: null });
                onClose?.();
              }}
              className={`flex min-h-11 items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] md:min-h-8 md:py-0.5 ${
                tagFilter === null ? "stitch-accent-soft" : "hover:opacity-80"
              }`}
            >
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: "var(--accent-soft-text)", opacity: tagFilter === null ? 1 : 0.45 }}
                aria-hidden="true"
              />
              {t("tag.all")}
            </button>
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                aria-pressed={tagFilter === tag}
                onClick={() => {
                  toggleTag(tag);
                  onClose?.();
                }}
                className={`flex min-h-11 items-center gap-2 rounded-lg py-1 pl-4 pr-2 text-left text-[12.5px] md:min-h-8 md:py-0.5 ${
                  tagFilter === tag ? "stitch-accent-soft" : "hover:opacity-80"
                }`}
              >
                <span
                  className="h-px w-2 shrink-0"
                  style={{ backgroundColor: "var(--border)" }}
                  aria-hidden="true"
                />
                <span className="truncate">{tag}</span>
                {(tagCounts.get(tag) ?? 0) > 0 && (
                  <span className="stitch-tabular ml-auto shrink-0 text-[12px]" style={{ color: "var(--muted)" }}>
                    {tagCounts.get(tag)}
                  </span>
                )}
              </button>
            ))}
            {allTags.length === 0 && (
              <span className="px-2.5 py-1 text-[12px]" style={{ color: "var(--muted)" }}>
                {t("note.noTags")}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 휴지통: 카드를 끌어다 놓으면 삭제(휴지통 이동)된다. 누르면 휴지통도 열린다. */}
      <div className="mt-auto pt-3">
        <div
          {...trashDropProps}
          role="button"
          tabIndex={0}
          onClick={() => {
            // A press is the same intention as a drop: look at (and restore from) the trash.
            void openTrash();
            onClose?.();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            void openTrash();
            onClose?.();
          }}
          className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-dashed px-2.5 text-[12px] transition-colors md:min-h-8 ${
            dropTrash ? "ring-1 ring-red-400" : ""
          }`}
          style={{
            borderColor: dropTrash ? "var(--error-text)" : "var(--border)",
            backgroundColor: dropTrash ? "rgba(248,113,113,0.12)" : "transparent",
            color: dropTrash ? "var(--error-text)" : "var(--muted)",
          }}
          title={t("drag.trashHint")}
        >
          <Trash2 className="size-3.5 shrink-0" />
          <span className="truncate">{dropTrash ? t("drag.dropTrash") : t("drag.trashHint")}</span>
        </div>
      </div>
    </div>
  );
}
