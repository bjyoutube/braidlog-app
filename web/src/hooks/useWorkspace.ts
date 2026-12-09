/**
 * The workspace controller: every piece of state, every effect and every handler the shell needs,
 * in one hook. `App` keeps the layout and the routing decision; this keeps the session.
 *
 * Extracted verbatim from `App.tsx` (no behaviour change): the 0ms cache paint, the comment
 * prefetch, the WAAPI motion, drag & drop, the Escape shortcut, sign-in/invite handling and the
 * per-note request guards all moved as they were.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from "react";
import { createTranslator, type Locale } from "../i18n";
import { insertText, localStamp, prefixLines, toggleHeading, wrapSelection, type EditorKind } from "../lib/editor";
import { compressImage, formatBytes } from "../lib/image-compress";
import { animateDetailIn, animateFade, animateIn, animatePopover, EASE_PRIMARY, paneDuration } from "../lib/motion";
import { actorKind } from "../lib/actor";
import { getDraftText, setDraftText } from "../lib/draft-store";
import { agentOnboardingPrompt, blobToDataUrl, headingsOf, previewSummary, readInviteToken, stripWikiMarks, tagsOf } from "../lib/note-utils";
import { useNoteCache } from "./useNoteCache";
import { listCacheKey, useListCache } from "./useListCache";
import type {
  ActivityRow,
  CommentsFetch,
  CommentRow,
  FolderRow,
  HistoryRow,
  MemoDetail,
  MemoSummary,
  Role,
  TokenRow,
  TrashRow,
  ViewScope,
} from "../types";

// The shapes the list surfaces come back with, as far as the cache needs to know them.
interface ListPageBody {
  items: MemoSummary[];
  total?: number;
  next_cursor?: string | null;
}
interface FolderListBody {
  items?: FolderRow[];
  paths?: string[];
}
interface TagListBody {
  items?: Array<{ tag: string; count: number }>;
}
interface ActivityListBody {
  items?: ActivityRow[];
}

function matchesListText(item: MemoSummary, needle: string): boolean {
  const q = needle.toLowerCase();
  return (
    (item.title ?? "").toLowerCase().includes(q) ||
    (item.summary_l0 ?? "").toLowerCase().includes(q) ||
    tagsOf(item).some((tag) => tag.toLowerCase().includes(q))
  );
}

export function useWorkspace() {
  const [locale, setLocale] = useState<Locale>(() => (localStorage.getItem("sn2.locale") as Locale) || "ko");
  const t = createTranslator(locale);

  const [theme, setTheme] = useState<string>(() => localStorage.getItem("sn2.theme") || "midnight-indigo");
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountSub, setAccountSub] = useState<"none" | "lang" | "theme">("none");

  const [token, setToken] = useState<string>(() => localStorage.getItem("sn2.token") || "");
  // Password change dialog (the only credential a person manages from inside the app).
  const [pwOpen, setPwOpen] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNext, setPwNext] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  // Drag & drop: a note card carried onto a sidebar folder, or onto the trash.
  const [dragMemoId, setDragMemoId] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const [dropTrash, setDropTrash] = useState(false);
  // Share link dialog for the open note.
  const [shareOpen, setShareOpen] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareInfo, setShareInfo] = useState<{ shared: boolean; token?: string; path?: string } | null>(null);
  // A failed share-status read is its own state: treating it as `shared: false` told the reader
  // their note was private when the server had simply not answered.
  const [shareState, setShareState] = useState<"loading" | "ready" | "error">("loading");
  // Comment attachments (small photos live inline as data URIs — no bucket needed).
  const [commentAttachBusy, setCommentAttachBusy] = useState(false);
  // Photos attached to the next comment. They live beside the text instead of inside it, so the
  // textarea never shows a 200 KB data URI.
  const [commentImages, setCommentImages] = useState<string[]>([]);
  const [commentDropHot, setCommentDropHot] = useState(false);
  // Motion targets and the share link's "copied" flag.
  const [shareCopied, setShareCopied] = useState(false);
  const sharePanelRef = useRef<HTMLDivElement | null>(null);
  const pwPanelRef = useRef<HTMLDivElement | null>(null);
  const detailPaneRef = useRef<HTMLDivElement | null>(null);
  const drawerOverlayRef = useRef<HTMLDivElement | null>(null);
  const toastRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "gallery">(
    () => (localStorage.getItem("sn2.view") as "list" | "gallery") || "list",
  );

  const [items, setItems] = useState<MemoSummary[]>([]);
  const [allItems, setAllItems] = useState<MemoSummary[]>([]);
  const [workspaceTotal, setWorkspaceTotal] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<"auth" | "error" | null>(null);
  const [totalNotes, setTotalNotes] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [search, setSearch] = useState("");
  const [searchText, setSearchText] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  // #12: tags come from the whole workspace, not from the one page of notes the list has loaded.
  const [globalTags, setGlobalTags] = useState<Array<{ tag: string; count: number }>>([]);
  // Organisation: folder tree, pinned/archived/activity views, actor filter.
  const [scope, setScope] = useState<ViewScope>("all");
  const [folders, setFolders] = useState<FolderRow[]>([]);
  // True once the first `/folders` answer (or a 304 for a cached one) has landed: the sidebar
  // must not say "폴더가 없습니다" while it is still asking, which read as a broken tree.
  const [foldersLoaded, setFoldersLoaded] = useState(false);
  const [folderPaths, setFolderPaths] = useState<string[]>([]);
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<string[]>([]);
  const [actorFilter, setActorFilter] = useState<string | null>(null);
  const [activityRows, setActivityRows] = useState<ActivityRow[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  // C1: the document the reader asked to preview (note attachment or the viewer-test page).
  const [docPreview, setDocPreview] = useState<{ url: string; name: string } | null>(null);
  // The viewer-test page is a route (`/viewer-test`), not a modal, so leaving it is a navigation.
  // Reading `window.location.pathname` once at render made the flag stick for the life of the
  // tab: every sidebar press after it only changed React state, the URL stayed `/viewer-test`,
  // and the viewer kept the screen (live report "문서뷰어테스트 눌렀다가 다른것 누르면 먹통").
  const viewerTestPath = () =>
    typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/viewer-test";
  const [viewerTestRoute, setViewerTestRoute] = useState<boolean>(viewerTestPath);
  const [historyDiff, setHistoryDiff] = useState(false);
  const [inviteExpiry, setInviteExpiry] = useState<number>(0);
  const [keepOriginal, setKeepOriginal] = useState(false);
  const [composerFolder, setComposerFolder] = useState("");
  const [composerTab, setComposerTab] = useState<"write" | "preview">("write");
  const [editFolder, setEditFolder] = useState("");
  // The folder as it was when editing started, so a reload knows whether the user typed their own
  // value (keep it) or never touched it (adopt whatever the newest version says).
  const [editFolderBase, setEditFolderBase] = useState("");
  const [editorTab, setEditorTab] = useState<"write" | "preview">("write");
  const [uploading, setUploading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<"notfound" | "error" | null>(null);
  // The composer's text and the inline editor's body live outside React (`lib/draft-store`): they
  // used to be state at this root, so every keystroke — and every chunk of a long paste — repainted
  // the sidebar tree, the 40-card list and the modals. Only the textarea subscribes now; the
  // handlers below read the store when they run, so an async reply writes over what was typed.
  const setDraft = (next: string | ((prev: string) => string)) => setDraftText("draft", next);
  const [submitting, setSubmitting] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [blobEnabled, setBlobEnabled] = useState(false);

  // Mobile drawer swipe state (zero flash on close)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const swipeRef = useRef<{ x: number; y: number; active: boolean | null }>({ x: 0, y: 0, active: null });
  const detailReqRef = useRef(0);
  const lastDetailFetchRef = useRef<{ id: string; at: number } | null>(null);
  // Which `/query` answer owns the list. A filter, a search or a scope change issues a new
  // request; the older one may still be on the wire, and its rows must not overwrite the newer
  // answer (the classic "click All notes, see the tag's page arrive last" bug).
  const listReqRef = useRef(0);
  // Which `/tags` answer the sidebar may paint: a scope change issues a new request while the
  // older one is still in the air, and the late answer used to describe the wrong folder.
  const tagsReqRef = useRef(0);
  // One flag press at a time: a double tap used to send the same pin/archive/checklist write twice.
  const memoFlagBusyRef = useRef(false);
  const taskBusyRef = useRef(false);
  // #16: which note the pane is actually showing. An async answer (history, reload-latest) that
  // comes back after the user moved to another note is discarded instead of repainting that note.
  const openNoteIdRef = useRef<string | null>(null);
  // The session's note cache (bodies, discussion, prefetch, 304 revalidation). It also drops
  // everything when the credential changes, because a different reader is a different session.
  const cache = useNoteCache(token);
  const { readDetail, readComments, prefetchDetail, rememberComments, warmTopNotes } = cache;
  // The list surfaces' snapshot cache: the note list, the folder tree, the tag counts and the
  // activity feed paint from the last answer in 0 ms and revalidate behind it with If-None-Match.
  const listCache = useListCache(token);

  // True while the pane shows a note whose body has not arrived yet (title/actor from the list).
  const [detailBodyPending, setDetailBodyPending] = useState(false);
  // The list row behind a pending pane: its L0 summary fills the body area until the text lands.
  const [detailPreview, setDetailPreview] = useState<{ title: string; summary: string } | null>(null);
  const detailContentRef = useRef<HTMLDivElement | null>(null);
  // Comments: the list container is faded as one piece when (and only when) it lands late.
  const commentsFadeRef = useRef<HTMLDivElement | null>(null);
  const commentsInstantRef = useRef(true);
  const commentsFadedRef = useRef(false);

  // Outline resizer on desktop
  const [outlineWidth, setOutlineWidth] = useState<number>(() => Number(localStorage.getItem("sn2.outlineW")) || 240);
  const mainRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // The open document: back closes the viewer itself, before it closes the note.
  const docPreviewRef = useRef<{ url: string; name: string } | null>(null);
  docPreviewRef.current = docPreview;
  const docPreviewWasOpenRef = useRef(false);
  useEffect(() => {
    // Opening a document pushes one history entry so the browser back button has something to
    // pop; closing it any other way leaves that entry alone and is not re-pushed.
    if (docPreview && !docPreviewWasOpenRef.current) {
      window.history.pushState({ doc: 1 }, "", window.location.href);
    }
    docPreviewWasOpenRef.current = Boolean(docPreview);
  }, [docPreview]);

  // AI Insight, Wikilink preview, Delete confirm, Stats & Import modals
  const [insightMd, setInsightMd] = useState("");
  // The version the shown insight was generated from; `detail.version` moving past it is what
  // marks the insight stale ("본문이 바뀌었습니다").
  const [insightVersion, setInsightVersion] = useState<number | null>(null);
  const [insightUpdatedAt, setInsightUpdatedAt] = useState<string | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const setEditDraft = (next: string | ((prev: string) => string)) => setDraftText("edit", next);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // R1/#14: what the user had typed when a 409 arrived, kept next to the version that won.
  const [editConflict, setEditConflict] = useState<{
    draft: string;
    latest: string;
    folderMine: string;
    folderTheirs: string;
  } | null>(null);
  const [wikiPreview, setWikiPreview] = useState<{ title: string; summary: string } | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsRows, setStatsRows] = useState<Array<{ agent_id: string; calls: number; res_bytes: number }>>([]);
  const [importOpen, setImportOpen] = useState(false);

  // Collaboration & admin surfaces: who am I, invites, trash, history, comments.
  const [myRole, setMyRole] = useState<Role | null>(null);
  // The signed-in person's username (null for an agent token, which has no username).
  const [myName, setMyName] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  // An invitation can be for a person (a link they sign in with) or for an agent (a prompt with
  // the token). It used to be pinned to "agent", so a human link could never be created.
  const [inviteKind, setInviteKind] = useState<"human" | "agent">("agent");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("write");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [inviteOutput, setInviteOutput] = useState("");
  const [inviteShare, setInviteShare] = useState<{ url: string; text: string } | null>(null);
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [tokensError, setTokensError] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashRows, setTrashRows] = useState<TrashRow[]>([]);
  const [trashBusy, setTrashBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState<HistoryRow[]>([]);
  const [historyCurrent, setHistoryCurrent] = useState<number | null>(null);
  const [historyPick, setHistoryPick] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [comments, setComments] = useState<CommentRow[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const commentFileRef = useRef<HTMLInputElement | null>(null);
  const [toast, setToast] = useState("");
  // A toast can carry one action ("실행 취소") for the few seconds it is on screen.
  const [toastAction, setToastAction] = useState<{ label: string; run: () => void } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  // Bumped on every sign-out (and rejected credential): the shell is remounted under this key, so
  // no component-local state from the previous reader survives into the next session.
  const [sessionKey, setSessionKey] = useState(0);
  const [statsError, setStatsError] = useState<"forbidden" | "error" | null>(null);

  // Markdown toolbar (composer + inline editor): cursors, uploads and fullscreen.
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const toolbarFileRef = useRef<HTMLInputElement>(null);
  const [toolbarTarget, setToolbarTarget] = useState<EditorKind>("draft");
  const [composerFull, setComposerFull] = useState(false);
  const [editorFull, setEditorFull] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("sn2.theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem("sn2.locale", locale);
  }, [locale]);

  const dismissToast = () => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast("");
    setToastAction(null);
  };

  const showToast = (message: string, action?: { label: string; run: () => void }) => {
    // A second toast used to be cleared by the *first* toast's timer, cutting the new one short.
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(message);
    setToastAction(action ?? null);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast("");
      setToastAction(null);
    }, action ? 6000 : 4000);
  };

  /**
   * Which keys stay open, top-most first, and how it closes.
   *
   * The list is rebuilt every render and read by one key listener; keeping it in a ref lets the
   * listener stay attached once while always seeing the current screen. One `Esc` closes only
   * the top-most surface — with the lightbox over the history dialog it used to close both, and
   * the focus went back to a control that had gone with it.
   */
  const escLayersRef = useRef<Array<() => void>>([]);
  {
    const close: Array<() => void> = [];
    // Highest z-order first, then the dialogs, then the inline full-screen modes, then the
    // menus, the mobile drawer, the search bar and finally the stats screen.
    if (lightbox) close.push(() => setLightbox(null));
    if (docPreview) close.push(() => setDocPreview(null));
    if (deleteOpen) close.push(() => setDeleteOpen(false));
    if (shareOpen) close.push(() => setShareOpen(false));
    if (pwOpen) close.push(() => setPwOpen(false));
    if (inviteOpen) close.push(() => setInviteOpen(false));
    if (trashOpen) close.push(() => setTrashOpen(false));
    if (historyOpen) close.push(() => setHistoryOpen(false));
    if (importOpen) close.push(() => setImportOpen(false));
    if (wikiPreview !== null) close.push(() => setWikiPreview(null));
    if (composerFull) close.push(() => setComposerFull(false));
    if (editorFull) close.push(() => setEditorFull(false));
    if (themeMenuOpen) close.push(() => setThemeMenuOpen(false));
    if (accountMenuOpen || accountSub !== "none") {
      close.push(() => {
        setAccountMenuOpen(false);
        setAccountSub("none");
      });
    }
    if (drawerOpen) close.push(() => setDrawerOpen(false));
    if (searchOpen) close.push(() => setSearchOpen(false));
    if (statsOpen) close.push(() => setStatsOpen(false));
    escLayersRef.current = close;
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // These overlays were only closable by their buttons or the backdrop; a keyboard user who
      // tabbed off the button (or a phone with a hardware keyboard) had no way out with Esc.
      const top = escLayersRef.current[0];
      if (top) top();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const authHeaders = () => ({
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "Content-Type": "application/json",
  });

  /** A public share page must not wake the workspace's own read routes behind it. */
  const publicShareRoute =
    typeof window !== "undefined" && /^\/p\/[A-Za-z0-9]+\/?$/.test(window.location.pathname);

  /**
   * One status code, one sentence. "연결을 확인하세요" for a 403 or a 413 told the person nothing
   * they could act on; each of these is a different thing to do next.
   */
  const statusMessage = (status: number, code?: string): string => {
    if (code === "page_trashed") return t("error.pageTrashed");
    if (code === "too_many_tags" || code === "tag_too_long" || code === "invalid_tags") return t("error.tagInvalid");
    if (status === 401) return t("error.unauthorized");
    if (status === 403) return t("error.forbidden");
    if (status === 404) return t("error.notFound");
    if (status === 409) return t("note.editConflict");
    if (status === 413) return t("error.tooLarge");
    if (status === 429) return t("login.throttled");
    if (status === 503) return t("error.unavailable");
    return t("error.loadFailed");
  };

  /**
   * Is this note gone from the workspace (trashed or purged)?
   *
   * A delete whose answer was not a 200 is only a refusal until the server says the note is no
   * longer there: the live workspace answered a delete that really trashed the note with 409, and
   * the reader was left with a conflict message over a note that had gone to the trash.
   */
  const pageGone = async (id: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}`, { headers: authHeaders() });
      // 404 is the server's "not here". A network error or a 5xx is not evidence that it left,
      // so the caller keeps the note on screen and says what failed instead.
      return res.status === 404;
    } catch {
      return false;
    }
  };

  /**
   * A rejected credential ends the session everywhere, not just on the list: reset the reader's
   * surfaces and let the shell show the sign-in door again.
   */
  const noteUnauthorized = (res: Response): boolean => {
    if (res.status !== 401 || demoMode) return false;
    window.dispatchEvent(new CustomEvent("sn2-unauthorized"));
    return true;
  };

  // --- Overlay accessibility: one place for focus trapping, scroll lock and Esc ----------------
  // A dialog that lets Tab wander into the page behind it is unusable with a keyboard, and a
  // sheet that leaves the list scrolling under it feels broken on a phone.
  const dialogOpen =
    deleteOpen || wikiPreview !== null || shareOpen || pwOpen || inviteOpen || trashOpen ||
    historyOpen || importOpen || lightbox !== null || drawerOpen || docPreview !== null;
  useEffect(() => {
    if (!dialogOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const container = (): HTMLElement | null => {
      const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
      if (dialogs.length > 0) return dialogs[dialogs.length - 1];
      return document.querySelector<HTMLElement>(".stitch-sidebar");
    };
    const focusables = (root: HTMLElement): HTMLElement[] =>
      [...root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((el) => el.offsetParent !== null || el === document.activeElement);

    // Move the first focus into the overlay (so Esc/Tab start there, not in the page behind),
    // and give it back to the control that opened it when the overlay closes.
    const opener = document.activeElement as HTMLElement | null;
    const active = document.activeElement;
    const root = container();
    if (root && !root.contains(active)) {
      const first = focusables(root)[0];
      first?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const node = container();
      if (!node) return;
      const items = focusables(node);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (!node.contains(current)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [dialogOpen]);

  /** The list row (or activity row) as a detail shape: title, folder, actor and version at 0ms. */
  const shellFor = (id: string): MemoDetail | null => {
    const row = items.find((i) => i.id === id) ?? allItems.find((i) => i.id === id);
    if (row) {
      return {
        id: row.id,
        title: row.title,
        content_md: "",
        version: row.version,
        last_actor: row.last_actor,
        actor_kind: row.actor_kind,
        updated_at: row.updated_at,
        folder: row.folder ?? "",
        pinned: Boolean(row.pinned),
        status: row.status,
      };
    }
    const act = activityRows.find((r) => r.memo_id === id);
    if (act) {
      return {
        id: act.memo_id,
        title: act.title,
        content_md: "",
        version: act.version ?? 0,
        last_actor: act.actor,
        actor_kind: act.actor_kind,
        updated_at: act.created_at,
        folder: "",
        pinned: false,
        status: "normal",
      };
    }
    return null;
  };

  /** The L0 summary under a pending title, without the title repeated at its head. */
  const summaryOf = (id: string): string => {
    const row = items.find((i) => i.id === id) ?? allItems.find((i) => i.id === id);
    if (!row) return "";
    const raw = stripWikiMarks((row.summary_l0 ?? "").trim());
    return previewSummary(raw, row.title ?? "");
  };

  /** Two reads of the same note: does the screen already show this? */
  const sameDetail = (a: MemoDetail, b: MemoDetail): boolean =>
    a.id === b.id &&
    a.version === b.version &&
    a.content_md === b.content_md &&
    a.title === b.title &&
    a.folder === b.folder &&
    a.pinned === b.pinned &&
    a.status === b.status &&
    a.updated_at === b.updated_at &&
    a.last_actor === b.last_actor &&
    (a.insight_md ?? "") === (b.insight_md ?? "") &&
    (a.insight_version ?? null) === (b.insight_version ?? null);

  const loadList = async (
    q = search,
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null },
  ) => {
    // Any list the reader navigates to replaces the viewer-test page.
    leaveViewerTest();
    const wantedScope = opts?.scope ?? scope;
    const wantedFolder = opts?.folder !== undefined ? opts.folder : folderFilter;
    const wantedActor = opts?.actor !== undefined ? opts.actor : actorFilter;
    if (wantedScope === "activity") {
      await loadActivity();
      return;
    }
    if (wantedScope === "graph") return;
    // The tag is resolved here (not from state later) so a caller that clears the filter can
    // pass `{ tag: null }` and be sure the request does not carry the old tag.
    const wantedTag = opts?.tag !== undefined ? opts.tag : tagFilter;
    // Which `/query` answer owns the list. A filter, a search or a scope change issues a new
    // request; the older one may still be on the wire, and its rows must not overwrite the newer
    // answer (the classic "click All notes, see the tag's page arrive last" bug).
    const reqId = ++listReqRef.current;
    // One snapshot per (search, scope, folder, actor, tag). A search answer is per-keystroke and
    // stays on the network; every scope the reader lands on is cached.
    const snapshotKey = q.trim()
      ? null
      : listCacheKey({ surface: "query", scope: wantedScope, folder: wantedFolder, actor: wantedActor, tag: wantedTag });
    // 0ms paint: the list this reader last saw in this scope, drawn before the network answers.
    const snapshot = snapshotKey ? listCache.peek<ListPageBody>(snapshotKey) : null;
    // Only the whole live workspace teaches the chrome its totals: a cached archive/folder/tag
    // page must not paint "전체 0" over 73 notes.
    const teachesWorkspace =
      !q.trim() && !wantedTag && !wantedActor && wantedFolder === null && wantedScope === "all";
    if (snapshot) {
      setItems(snapshot.body.items);
      setTotalNotes(Number(snapshot.body.total ?? snapshot.body.items.length));
      setNextCursor(snapshot.body.next_cursor ?? null);
      if (teachesWorkspace) {
        setAllItems(snapshot.body.items);
        setWorkspaceTotal(Number(snapshot.body.total ?? snapshot.body.items.length));
      }
      setListError(null);
      setListLoading(false);
    } else {
      setListLoading(true);
    }
    try {
      const params = new URLSearchParams({ limit: "40" });
      if (q.trim()) params.set("q", q.trim());
      if (wantedScope === "archived") params.set("status", "archived");
      // "고정된 메모" is a server scope too, so the list holds exactly the pinned notes (and the
      // tag counts, asked for with the same filter, describe exactly that list).
      if (wantedScope === "pinned") params.set("pinned", "1");
      if (wantedFolder !== null) params.set("folder", wantedFolder);
      if (wantedActor) params.set("actor", wantedActor);
      // #12: the tag filter is a server-side scope, so it reaches notes past the first page.
      if (wantedTag) params.set("tag", wantedTag);
      const headers: Record<string, string> = authHeaders();
      // The background pass costs a 304 when nothing moved, so the painted snapshot stays.
      if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
      const res = await fetch(`/api/v1/query?${params.toString()}`, { headers });
      // A newer request owns the screen now: this answer (an old filter, an old scope) is stale.
      if (reqId !== listReqRef.current) return;
      if (res.status === 304) {
        // Nothing moved: the painted snapshot is the answer. The chrome still needs its own pass
        // — a reload used to answer 304 for the list and stop here, so `/folders` was never even
        // asked and the sidebar sat empty (the live "폴더 없음" report).
        setListError(null);
        if (!q.trim()) {
          void loadFolders();
          void loadTags({ scope: wantedScope, folder: wantedFolder, actor: wantedActor });
        }
        return;
      }
      if (res.status === 401 && demoMode && token !== "demo-public-readonly") {
        // A stale token in storage must not hide the public demo notes.
        setToken("demo-public-readonly");
        localStorage.setItem("sn2.token", "demo-public-readonly");
        return;
      }
      if (res.status === 401) {
        // Distinguish "no/expired token" from "no notes yet" so the user is not sent
        // hunting for an empty workspace they cannot see.
        noteUnauthorized(res);
        setListError("auth");
        return;
      }
      if (!res.ok) {
        setListError("error");
        return;
      }
      const data = (await res.json()) as ListPageBody;
      // A newer request owns the screen now: this answer (an old filter, an old scope) is stale.
      if (reqId !== listReqRef.current) return;
      const list = (data.items ?? []) as MemoSummary[];
      const tot = Number(data.total ?? list.length);
      // A row that moved on (another writer, another device) makes its cached body stale: drop it
      // so the next open paints the list row and fetches instead of showing yesterday's text.
      for (const row of list) {
        const cached = cache.detailOf(row.id);
        if (cached && cached.version !== row.version) cache.forgetDetail(row.id);
      }
      setItems(list);
      setTotalNotes(tot);
      // Keyset cursor from `/api/v1/query` (list mode): a workspace bigger than one page
      // keeps the rest one press away instead of silently ending at 40 notes.
      const nextCursor = data.next_cursor ?? null;
      setNextCursor(nextCursor);
      setListError(null);
      // `allItems` feeds the sidebar's tag/actor counts and must stay the whole workspace: a
      // filtered page (search, tag, folder, actor) no longer overwrites it, or clearing a filter
      // would leave the chrome describing the filtered set. The archive and pinned scopes are
      // subsets too — reading them used to overwrite the workspace totals with 0 ("전체 0").
      if (!q.trim() && !wantedTag && !wantedActor && wantedFolder === null && wantedScope === "all") {
        setAllItems(list);
        setWorkspaceTotal(tot);
        // Keep the snapshot honest with the ETag it arrived with, so the next visit is a 304.
        if (snapshotKey) {
          listCache.put(snapshotKey, { items: list, total: tot, next_cursor: nextCursor }, res.headers.get("ETag"));
        }
      }
      // Fresh folder counts and tag counts keep the sidebar in step with edits made elsewhere.
      // A search never changes the workspace's folders or tags: asking for them on every
      // keystroke was two extra round trips per character.
      if (!q.trim()) {
        void loadFolders();
        // Same scope as the list above: the counts the sidebar prints are the counts a press
        // of that tag will list.
        void loadTags({ scope: wantedScope, folder: wantedFolder, actor: wantedActor });
      }
      // The five notes a thumb is most likely to hit next, fetched while the reader scans the list.
      if (!q.trim() && !wantedTag && reqId === listReqRef.current) warmTopNotes(list);
    } catch {
      // Offline with a snapshot on screen: the list the reader last saw beats an empty one.
      if (reqId === listReqRef.current && !snapshot) setListError("error");
    } finally {
      if (reqId === listReqRef.current) setListLoading(false);
    }
  };

  const loadActivity = async () => {
    const key = listCacheKey({ surface: "activity", limit: 80 });
    // The feed paints from the last timeline, then revalidates behind it.
    const snapshot = listCache.peek<ActivityListBody>(key);
    if (snapshot) {
      setActivityRows(snapshot.body.items ?? []);
      setActivityError(false);
      setActivityLoading(false);
    } else {
      setActivityLoading(true);
    }
    setActivityError(false);
    const headers: Record<string, string> = authHeaders();
    if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
    try {
      const res = await fetch("/api/v1/activity?limit=80", { headers });
      if (res.status === 304) return;
      if (res.status === 401) {
        noteUnauthorized(res);
        return;
      }
      if (!res.ok) {
        setActivityError(true);
        return;
      }
      const data = (await res.json()) as ActivityListBody;
      const rows = (data.items ?? []) as ActivityRow[];
      listCache.put(key, { items: rows }, res.headers.get("ETag"));
      setActivityRows(rows);
    } catch {
      // #17: a failure is a state of its own — not the same as "no activity yet".
      // A painted snapshot is not a failure the reader needs to see.
      if (!snapshot) setActivityError(true);
    } finally {
      setActivityLoading(false);
    }
  };

  const loadFolders = async () => {
    const key = listCacheKey({ surface: "folders" });
    const snapshot = listCache.peek<FolderListBody>(key);
    if (snapshot) {
      setFolders(snapshot.body.items ?? []);
      setFolderPaths(snapshot.body.paths ?? []);
    }
    const headers: Record<string, string> = authHeaders();
    if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
    try {
      const res = await fetch("/api/v1/folders", { headers });
      if (res.status === 304) {
        setFoldersLoaded(true);
        return;
      }
      if (res.status === 401) {
        noteUnauthorized(res);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as FolderListBody;
      listCache.put(key, { items: data.items ?? [], paths: data.paths ?? [] }, res.headers.get("ETag"));
      setFolders((data.items ?? []) as FolderRow[]);
      setFolderPaths((data.paths ?? []) as string[]);
      setFoldersLoaded(true);
    } catch {
      // navigation chrome only; the empty copy stays hidden rather than lying about a failure
    }
  };

  /**
   * The sidebar's tag counts, read under the list's own scope (`status`, `folder`, `actor`,
   * `pinned`). The number on a tag has to be the number of notes pressing it lists, so the
   * counts are asked for with exactly the filters the list uses — a workspace-wide count under
   * an archived, folder or actor scope advertised notes that scope could never show (live
   * report: "태그에 숫자는 써있는데 누르면 해당 메모 없슴"). Callers pass the resolved values, not the
   * state, because they change together with the request.
   */
  const loadTags = async (
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null },
  ) => {
    // The sidebar's counts belong to the list on screen. Two answers can be on the wire (a folder
    // press and the list reload that follows it); the older one must not paint over the newer —
    // the same guard the list and the note pane already kept.
    const tagsReqId = ++tagsReqRef.current;
    const wantedScope = opts?.scope ?? scope;
    const wantedFolder = opts?.folder !== undefined ? opts.folder : folderFilter;
    const wantedActor = opts?.actor !== undefined ? opts.actor : actorFilter;
    const wantedStatus = wantedScope === "archived" ? "archived" : "normal";
    const wantedPinned = wantedScope === "pinned";
    const key = listCacheKey({
      surface: "tags",
      status: wantedStatus,
      folder: wantedFolder,
      actor: wantedActor,
      pinned: wantedPinned ? 1 : null,
    });
    const snapshot = listCache.peek<TagListBody>(key);
    if (snapshot && tagsReqId === tagsReqRef.current) {
      setGlobalTags((snapshot.body.items ?? []).filter((row) => row && typeof row.tag === "string"));
    }
    const headers: Record<string, string> = authHeaders();
    if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
    const params = new URLSearchParams({ status: wantedStatus });
    if (wantedFolder !== null) params.set("folder", wantedFolder);
    if (wantedActor) params.set("actor", wantedActor);
    if (wantedPinned) params.set("pinned", "1");
    try {
      const res = await fetch(`/api/v1/tags?${params.toString()}`, { headers });
      if (res.status === 304) return;
      if (res.status === 401) {
        noteUnauthorized(res);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as TagListBody;
      if (tagsReqId !== tagsReqRef.current) return;
      const items = (data.items ?? []).filter((row) => row && typeof row.tag === "string");
      listCache.put(key, { items }, res.headers.get("ETag"));
      setGlobalTags(items);
    } catch {
      // the tag list is navigation chrome; the local counts still render
    }
  };

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    // Page 2 belongs to the list the reader is on now; a filter change meanwhile makes it moot.
    const reqId = listReqRef.current;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ limit: "40", cursor: nextCursor });
      // Search results page with their own `off|<n>` cursor: keep `q` so page 2 is the same query.
      if (search.trim()) params.set("q", search.trim());
      if (scope === "archived") params.set("status", "archived");
      if (scope === "pinned") params.set("pinned", "1");
      if (folderFilter !== null) params.set("folder", folderFilter);
      if (actorFilter) params.set("actor", actorFilter);
      if (tagFilter) params.set("tag", tagFilter);
      const res = await fetch(`/api/v1/query?${params.toString()}`, {
        headers: authHeaders(),
      });
      if (reqId !== listReqRef.current) return;
      if (!res.ok) {
        setListError("error");
        return;
      }
      const data = await res.json();
      if (reqId !== listReqRef.current) return;
      const page = (data.items ?? []) as MemoSummary[];
      // Compute the merge outside the state updater: calling `setAllItems` inside it made React
      // run a second state update during render (N5).
      const seen = new Set(items.map((i) => i.id));
      const merged = [...items, ...page.filter((i) => !seen.has(i.id))];
      setItems(merged);
      if (!search.trim()) setAllItems(merged);
      setTotalNotes(Number(data.total ?? totalNotes));
      setNextCursor((data.next_cursor as string | null | undefined) ?? null);
      setListError(null);
    } catch {
      if (reqId === listReqRef.current) setListError("error");
    } finally {
      setLoadingMore(false);
    }
  };

  /**
   * Everything that belonged to one reader. Logging out (or being rejected) must leave nothing
   * of it behind — not a cached body, not a draft, not a filter, not an open drawer.
   */
  const resetSessionSurfaces = () => {
    cache.clear();
    listCache.clear();
    openNoteIdRef.current = null;
    detailReqRef.current += 1;
    listReqRef.current += 1;
    if (window.location.pathname !== "/") window.history.replaceState(null, "", "/");
    setSelectedId(null);
    setDetail(null);
    setDetailBodyPending(false);
    setDetailPreview(null);
    setDetailLoading(false);
    setDetailError(null);
    setEditing(false);
    setEditDraft("");
    setEditFolder("");
    setEditFolderBase("");
    setEditError(null);
    setEditConflict(null);
    setEditorFull(false);
    setItems([]);
    setAllItems([]);
    setWorkspaceTotal(null);
    setTotalNotes(0);
    setNextCursor(null);
    setLoadingMore(false);
    setListLoading(false);
    setSearch("");
    setSearchText("");
    setSearchOpen(false);
    setTagFilter(null);
    setGlobalTags([]);
    setScope("all");
    setFolders([]);
    setFolderPaths([]);
    setFolderFilter(null);
    setCollapsedFolders([]);
    setActorFilter(null);
    setActivityRows([]);
    setActivityError(false);
    setActivityLoading(false);
    setDraft("");
    setComposerFolder("");
    setComposerTab("write");
    setComposerFull(false);
    setSubmitting(false);
    setComments([]);
    setCommentsError(false);
    setCommentsLoading(false);
    setCommentDraft("");
    setCommentImages([]);
    setCommentBusy(false);
    setInsightMd("");
    setInsightLoading(false);
    setDeleteOpen(false);
    setShareOpen(false);
    setShareInfo(null);
    setShareState("loading");
    setShareBusy(false);
    setShareCopied(false);
    setPwOpen(false);
    setPwCurrent("");
    setPwNext("");
    setPwConfirm("");
    setPwMsg(null);
    setPwBusy(false);
    setInviteOpen(false);
    setInviteName("");
    setInviteMsg(null);
    setInviteOutput("");
    setInviteShare(null);
    setTokens([]);
    setTokensError(false);
    setTokensLoading(false);
    setTrashOpen(false);
    setTrashRows([]);
    setHistoryOpen(false);
    setHistoryRows([]);
    setHistoryPick(null);
    setStatsOpen(false);
    setStatsRows([]);
    setStatsError(null);
    setImportOpen(false);
    setLightbox(null);
    setDocPreview(null);
    setWikiPreview(null);
    setDrawerOpen(false);
    setDragX(0);
    setDragging(false);
    setDragMemoId(null);
    setDropFolder(null);
    setDropTrash(false);
    setAccountMenuOpen(false);
    setAccountSub("none");
    setThemeMenuOpen(false);
    setMyRole(null);
    setMyName(null);
    setToast("");
    setToastAction(null);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    // A fresh mount for every child surface, so no component-local state survives the session.
    setSessionKey((k) => k + 1);
  };

  // --- Person-level auth: sign in with a password, sign out, change the password -------------
  const signIn = (nextToken: string) => {
    localStorage.setItem("sn2.token", nextToken);
    setListError(null);
    if (nextToken === token) {
      void loadList("");
      return;
    }
    // A different credential is a different reader: nothing from the previous session may stay
    // on screen while the new one loads (a stale note body was readable across sign-ins).
    resetSessionSurfaces();
    setToken(nextToken);
  };

  const signOut = async () => {
    // Tell the server first so the session row goes away with the token; a failed call must not
    // trap the user in a workspace they asked to leave.
    try {
      await fetch("/api/v1/auth/logout", { method: "POST", headers: authHeaders() });
    } catch {
      // offline: the local token is still dropped below
    }
    localStorage.removeItem("sn2.token");
    resetSessionSurfaces();
    setToken("");
    setListError("auth");
  };

  // A 401 anywhere in the workspace ends the session: every surface is dropped and the sign-in
  // door comes back, instead of a half-empty workspace that still shows the last reader's notes.
  useEffect(() => {
    const onUnauthorized = () => {
      localStorage.removeItem("sn2.token");
      resetSessionSurfaces();
      setToken("");
      setListError("auth");
    };
    window.addEventListener("sn2-unauthorized", onUnauthorized);
    return () => window.removeEventListener("sn2-unauthorized", onUnauthorized);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changePassword = async () => {
    if (pwBusy) return;
    if (pwNext.length < 8) {
      setPwMsg({ kind: "err", text: t("pw.tooShort") });
      return;
    }
    if (pwNext !== pwConfirm) {
      setPwMsg({ kind: "err", text: t("pw.mismatch") });
      return;
    }
    setPwBusy(true);
    setPwMsg(null);
    try {
      const res = await fetch("/api/v1/auth/change-password", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ current_password: pwCurrent, new_password: pwNext }),
      });
      if (res.status === 401) {
        setPwMsg({ kind: "err", text: t("pw.wrongCurrent") });
        return;
      }
      if (!res.ok) {
        setPwMsg({ kind: "err", text: t("pw.failed") });
        return;
      }
      setPwMsg({ kind: "ok", text: t("pw.done") });
      setPwCurrent("");
      setPwNext("");
      setPwConfirm("");
    } catch {
      setPwMsg({ kind: "err", text: t("pw.failed") });
    } finally {
      setPwBusy(false);
    }
  };

  // --- Organising by drag: a card dropped on a folder moves there, dropped on the trash goes ---
  const moveMemoToFolder = async (id: string, folder: string) => {
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ folder }),
      });
      if (!res.ok) {
        showToast(t("drag.failed"));
        return;
      }
      const saved = (await res.json().catch(() => ({}))) as {
        version?: number;
        folder?: string;
        pinned?: boolean;
        status?: string;
        updated_at?: string;
      };
      cache.patchDetail(id, (prev) => ({
        ...prev,
        folder: saved.folder ?? folder,
        version: typeof saved.version === "number" ? saved.version : prev.version,
        pinned: saved.pinned ?? prev.pinned,
        status: saved.status ?? prev.status,
        updated_at: saved.updated_at ?? prev.updated_at,
      }));
      showToast(folder ? t("drag.moved") : t("drag.movedRoot"));
      if (detail?.id === id) await openDetail(id);
      await loadList(search);
      void loadFolders();
    } catch {
      showToast(t("drag.failed"));
    }
  };

  const trashMemoById = async (id: string) => {
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}`, { method: "DELETE", headers: authHeaders() });
      // A refused delete is still a delete when the note is gone (the same false 409 the button
      // meets); a note that is really still there keeps its card and says why.
      if (!res.ok && res.status !== 404 && !(await pageGone(id))) {
        showToast(statusMessage(res.status));
        return;
      }
      showToast(t("drag.trashed"));
      cache.forgetDetail(id);
      cache.forgetComments(id);
      if (detail?.id === id) closeDetail();
      await loadList(search);
      void loadFolders();
    } catch {
      showToast(t("drag.failed"));
    }
  };

  const dropTargetProps = (folder: string | null) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (!dragMemoId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropFolder(folder);
    },
    onDragLeave: () => setDropFolder((current) => (current === folder ? null : current)),
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      const id = dragMemoId ?? e.dataTransfer.getData("text/plain");
      setDropFolder(null);
      setDragMemoId(null);
      if (id) void moveMemoToFolder(id, folder ?? "");
    },
  });

  const trashDropProps = {
    onDragOver: (e: ReactDragEvent) => {
      if (!dragMemoId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTrash(true);
    },
    onDragLeave: () => setDropTrash(false),
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      const id = dragMemoId ?? e.dataTransfer.getData("text/plain");
      setDropTrash(false);
      setDragMemoId(null);
      if (id) void trashMemoById(id);
    },
  };

  // --- Share link ------------------------------------------------------------------------
  const openShare = async () => {
    if (!detail) return;
    setShareOpen(true);
    setShareInfo(null);
    setShareState("loading");
    setShareBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(detail.id)}/share`, { headers: authHeaders() });
      if (!res.ok) {
        // Distinguish "the server said this note is private" from "the server did not answer".
        setShareState("error");
        return;
      }
      const data = (await res.json()) as { shared?: boolean; token?: string; path?: string };
      setShareInfo({ shared: Boolean(data.shared), token: data.token, path: data.path });
      setShareState("ready");
    } catch {
      setShareState("error");
    } finally {
      setShareBusy(false);
    }
  };

  const setShareEnabled = async (enabled: boolean) => {
    if (!detail || shareBusy) return;
    setShareBusy(true);
    hideShareError();
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(detail.id)}/share`, {
        method: enabled ? "POST" : "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        showToast(statusMessage(res.status));
        return;
      }
      const data = (await res.json()) as { shared?: boolean; token?: string; path?: string };
      setShareInfo({ shared: Boolean(data.shared), token: data.token, path: data.path });
      setShareState("ready");
    } catch {
      showToast(t("share.failed"));
    } finally {
      setShareBusy(false);
    }
  };

  /** Clear a share-status error so the reader can retry without closing the dialog. */
  const hideShareError = () => shareState === "error" && setShareState("loading");

  const shareUrl = shareInfo?.path ? `${window.location.origin}${shareInfo.path}` : "";

  // --- Comment photos: compress on the device, then keep the small WebP inline ----------------
  const attachCommentFiles = async (files: FileList | File[] | null | undefined) => {
    const list = Array.from(files ?? []);
    const image = list.find((file) => file.type.startsWith("image/"));
    if (!image) {
      if (list.length > 0) showToast(t("comments.imageOnly"));
      return;
    }
    // Compression is slow enough that the reader can move on; the photo belongs in the draft of
    // the note it was attached to, not in whatever comment box is open when it finishes.
    const targetNoteId = openNoteIdRef.current;
    setCommentAttachBusy(true);
    try {
      const compressed = await compressImage(image, { maxEdge: 1400, quality: 0.7 });
      if (compressed.bytes > 280_000) {
        showToast(t("comments.imageTooLarge"));
        return;
      }
      const dataUrl = await blobToDataUrl(compressed.blob);
      if (!/^data:image\//.test(dataUrl)) {
        showToast(t("comments.imageOnly"));
        return;
      }
      if (openNoteIdRef.current !== targetNoteId) return;
      // The photo is a chip beside the text: the textarea never holds a 200 KB data URI.
      setCommentImages((images) => [...images, dataUrl]);
    } catch {
      showToast(t("comments.imageFailed"));
    } finally {
      setCommentAttachBusy(false);
    }
  };

  useEffect(() => {
    // A public share page is one note and one fetch: the workspace behind it stays asleep.
    if (publicShareRoute) return;
    // `#invite=<token>` must leave the address bar as soon as we know whether this
    const invite = readInviteToken();
    const clearInviteHash = () =>
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    fetch("/api/v1/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((h: { read_only_demo?: boolean; blob_enabled?: boolean } | null) => {
        if (!h) return;
        setDemoMode(Boolean(h.read_only_demo));
        setBlobEnabled(Boolean(h.blob_enabled));
        if (h.read_only_demo) {
          // The read-only demo exposes exactly one public read token; use it
          // even when an older token is still sitting in localStorage.
          setToken("demo-public-readonly");
          localStorage.setItem("sn2.token", "demo-public-readonly");
          if (invite) {
            clearInviteHash();
            showToast(t("invite.inviteDemoIgnored"));
          }
          return;
        }
        if (invite) {
          localStorage.setItem("sn2.token", invite);
          clearInviteHash();
          showToast(t("invite.inviteApplied"));
          // Same token as before still needs a workspace reload; a new one refetches via the [token] effect.
          if (invite === token) void loadList("");
          else setToken(invite);
        }
      })
      .catch(() => {});
    // Runs once: the hash is consumed here, and the locale of this first paint is fine for toast text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The current token's role decides whether admin-only controls (manage access, purge) show.
  useEffect(() => {
    // A share_target entry (`/?share=1&title=&text=&url=`) lands with the draft already filled;
    // put the caret there so the person can add a note and press send.
    const params = new URLSearchParams(window.location.search);
    if (params.get("share") === "1") {
      window.setTimeout(() => draftRef.current?.focus(), 120);
    }
  }, []);

  useEffect(() => {
    if (!token || publicShareRoute) {
      setMyRole(null);
      setMyName(null);
      return;
    }
    let alive = true;
    fetch("/api/v1/auth/me", { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((me: { role?: Role; username?: string } | null) => {
        if (!alive) return;
        setMyRole(me?.role ?? null);
        setMyName(me?.username ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Comments follow the open note (by id, so a version reload does not refetch needlessly).
  const detailId = detail?.id ?? null;
  // The retry button asks for this note's discussion again, on purpose.
  const loadComments = async (memoId: string) => {
    setCommentsLoading(cache.commentsOf(memoId) === undefined);
    setCommentsError(false);
    const fetched = await readComments(memoId);
    if (openNoteIdRef.current !== memoId) return;
    if (fetched.status === "ok") {
      setComments(fetched.rows ?? []);
      setCommentsError(false);
    } else {
      setCommentsError(true);
    }
    setCommentsLoading(false);
  };
  useEffect(() => {
    if (!detailId) {
      setComments([]);
      setCommentDraft("");
      setCommentsError(false);
      setCommentsLoading(false);
      return;
    }
    let alive = true;
    const cached = cache.commentsOf(detailId);
    if (cached) {
      // `openDetail` already painted these in the note's own frame. Nothing flips to "loading";
      // only a stale copy is re-verified behind the drawn list, so new comments appear quietly.
      if (Date.now() - cache.commentsAge(detailId) < 20_000) return;
      void readComments(detailId).then((fetched) => {
        if (!alive || openNoteIdRef.current !== detailId || fetched.status !== "ok") return;
        setComments(fetched.rows ?? []);
      });
      return () => {
        alive = false;
      };
    }
    setComments([]);
    setCommentsLoading(true);
    setCommentsError(false);
    void readComments(detailId).then((fetched) => {
      if (!alive || openNoteIdRef.current !== detailId) return;
      if (fetched.status === "ok") setComments(fetched.rows ?? []);
      else setCommentsError(true);
      setCommentsLoading(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailId, token]);

  useEffect(() => {
    // A share_target entry (`/?share=1&title=&text=&url=`) lands with the draft already filled;
    // put the caret there so the person can add a note and press send.
    const params = new URLSearchParams(window.location.search);
    if (params.get("share") === "1") {
      window.setTimeout(() => draftRef.current?.focus(), 120);
    }
  }, []);

  useEffect(() => {
    if (!token || publicShareRoute) {
      // No credential, or a public share page (which owns its own single fetch): stop the
      // skeleton instead of spinning forever, and never wake the workspace behind /p/.
      setListLoading(false);
      return;
    }
    // `loadList` refreshes the folder and tag chrome itself; calling `loadFolders` here too sent
    // /api/v1/folders twice on every first visit.
    void loadList("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Motion. Each appearance animates once; the end state is committed so nothing snaps or
  // flickers when the animation is torn down, and `prefers-reduced-motion` skips it entirely.
  //
  // The pane is keyed by the note being opened (not by `detail`), so it slides in the moment the
  // tap paints — not when the body lands a round trip later.
  const paneAnimatedForRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!selectedId || !detail) {
      if (!selectedId) paneAnimatedForRef.current = null;
      return;
    }
    if (paneAnimatedForRef.current === selectedId) return;
    paneAnimatedForRef.current = selectedId;
    animateDetailIn(detailPaneRef.current);
  }, [selectedId, detail]);

  // The body replaces the skeleton/gray summary with a short fade, so the arrival reads as the
  // note filling in rather than the text snapping over the preview.
  const bodyAnimatedForRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!detail || detailBodyPending) return;
    if (bodyAnimatedForRef.current === detail.id) return;
    bodyAnimatedForRef.current = detail.id;
    // The body fades in after ~45% of the pane's travel, so text does not ghost through the pane
    // while it is still moving (the X-sourced continuity spec).
    animateIn(detailContentRef.current, { from: { opacity: 0 }, duration: 160, delay: 0 });
  }, [detail, detailBodyPending]);

  // Comments get no motion when they came with the note (the usual case now); the rare arrival
  // after the note is already up fades in as one block, opacity only, so nothing steps or jerks.
  useLayoutEffect(() => {
    if (commentsLoading || commentsFadedRef.current) return;
    commentsFadedRef.current = true;
    if (commentsInstantRef.current) return;
    animateFade(commentsFadeRef.current, 180);
  }, [comments, commentsLoading]);

  // Drawer: the panel slides in from the left and the backdrop fades under it.
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!drawerOpen) return;
    animateFade(drawerOverlayRef.current, 200);
    animateIn(drawerPanelRef.current, {
      from: { opacity: 0, transform: "translateX(-24px) scale(0.99)" },
      duration: paneDuration(),
      easing: EASE_PRIMARY,
    });
  }, [drawerOpen]);

  // Any surface that mounts on demand can opt into motion with `data-pop` (panel) or `data-fade`
  // (backdrop). The marker attribute keeps a re-render from replaying the entrance, and the layout
  // effect runs before the first paint so the panel never shows up fully drawn for one frame.
  useLayoutEffect(() => {
    for (const el of document.querySelectorAll<HTMLElement>("[data-pop]:not([data-popped])")) {
      el.dataset.popped = "1";
      animateIn(el, { from: { opacity: 0, transform: "translateY(12px) scale(0.97)" }, duration: 230 });
    }
    for (const el of document.querySelectorAll<HTMLElement>("[data-fade]:not([data-faded])")) {
      el.dataset.faded = "1";
      animateFade(el, 200);
    }
  }, [shareOpen, pwOpen, inviteOpen, trashOpen, historyOpen, importOpen, statsOpen, deleteOpen, wikiPreview, lightbox, drawerOpen, docPreview]);
  useEffect(() => {
    if (toast) {
      animatePopover(toastRef.current);
    }
  }, [toast]);

  useEffect(() => {
    if (!searchOpen) return;
    const trimmed = searchText.trim();
    if (trimmed === search) return;
    const timer = window.setTimeout(() => {
      setSearch(trimmed);
      setTagFilter(null);
      // State updates are not visible to the request issued in the same tick: pass the cleared
      // tag explicitly, or the search would still be filtered by the tag it just dropped.
      void loadList(trimmed, { tag: null });
    }, 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText, searchOpen]);

  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    if (selectedId) {
      el.scrollTop = 0;
      return;
    }
    const saved = Number(sessionStorage.getItem("sn2.scrollTop") || 0);
    if (saved <= 0) return;

    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    el.addEventListener("wheel", cancel, { passive: true, once: true });
    el.addEventListener("touchstart", cancel, { passive: true, once: true });

    const restore = () => {
      if (!cancelled && mainRef.current) mainRef.current.scrollTop = saved;
    };
    const raf = requestAnimationFrame(restore);
    const t1 = window.setTimeout(restore, 50);
    const t2 = window.setTimeout(restore, 140);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      el.removeEventListener("wheel", cancel);
      el.removeEventListener("touchstart", cancel);
    };
  }, [selectedId, items.length]);

  useEffect(() => {
    const onPopState = async () => {
      // Browser back with a document open closes the document, not the note underneath it.
      if (docPreviewRef.current) {
        setDocPreview(null);
        return;
      }
      const m = window.location.pathname.match(/^\/memo\/([^/]+)$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        // Back/forward lands on the same 0ms path as a tap: cache and list row first.
        await openDetail(id);
      } else {
        openNoteIdRef.current = null;
        setSelectedId(null);
        setDetail(null);
        setDetailBodyPending(false);
        setDetailPreview(null);
        setDetailError(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    if (token) void onPopState();
    return () => window.removeEventListener("popstate", onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Editing straight from the list: open the note, then flip the editor on with its content
  // already in the draft (the detail arrives after the click, so this runs on the loaded note).
  const editAfterLoadRef = useRef<string | null>(null);
  const openDetailForEdit = (id: string) => {
    editAfterLoadRef.current = id;
    if (detail?.id === id && !detailBodyPending) {
      setEditDraft(detail.content_md);
      setEditFolder(detail.folder ?? "");
      setEditFolderBase(detail.folder ?? "");
      setEditorTab("write");
      setEditError(null);
      setEditConflict(null);
      setEditing(true);
      editAfterLoadRef.current = null;
      return;
    }
    // otherwise openDetail opens the editor: at once from the cache, otherwise when the text lands.
    void openDetail(id);
  };

  const openDetail = async (id: string) => {
    if (mainRef.current && !selectedId) {
      sessionStorage.setItem("sn2.scrollTop", String(Math.round(mainRef.current.scrollTop)));
    }
    if (window.location.pathname !== `/memo/${encodeURIComponent(id)}`) {
      window.history.pushState({ memoId: id }, "", `/memo/${encodeURIComponent(id)}`);
    }
    // A deep link can land here twice in the same frame (route effect + first list paint). One
    // read within a quarter second is the same read; a deliberate re-open after a save is not.
    const now = Date.now();
    const last = lastDetailFetchRef.current;
    if (!last || last.id !== id || now - last.at > 250) {
      lastDetailFetchRef.current = { id, at: now };
    } else {
      return;
    }
    const reqId = ++detailReqRef.current;
    // A comment draft and its photos belong to the note they were written on.
    if (openNoteIdRef.current !== id) {
      setCommentDraft("");
      setCommentImages([]);
    }
    openNoteIdRef.current = id;
    setSelectedId(id);
    setEditing(false);
    setEditConflict(null);
    setEditFolderBase("");
    // A stored insight belongs to this note: paint it immediately, and let the fetch below
    // replace it if the note has a newer one.
    const cachedInsight = (cache.detailOf(id) ?? shellFor(id)) ?? null;
    setInsightMd(cachedInsight?.insight_md ?? "");
    setInsightVersion(cachedInsight?.insight_version ?? null);
    setInsightUpdatedAt(cachedInsight?.insight_updated_at ?? null);
    setDetailError(null);

    // 0ms: paint what we already know — the cached body, or the list row's title/actor/folder —
    // before the network is asked anything. Only a note we have never seen waits for a fetch.
    const cached = cache.detailOf(id);
    const shell = cached ?? shellFor(id);
    // The discussion rides along in the same frame: a cached list is painted with the body (0ms),
    // and a note we have never opened fetches body and comments in parallel, so the section never
    // shows up a beat after the note and shoves the page down.
    const cachedComments = cache.commentsOf(id);
    commentsInstantRef.current = Boolean(cachedComments);
    commentsFadedRef.current = false;
    setComments(cachedComments ?? []);
    setCommentsError(false);
    setCommentsLoading(!cachedComments);
    const commentsRequest = cachedComments ? null : readComments(id);
    const applyComments = (fetched: CommentsFetch) => {
      if (fetched.status === "ok") {
        setComments(fetched.rows ?? []);
        setCommentsError(false);
      } else {
        setCommentsError(true);
      }
      setCommentsLoading(false);
    };
    if (shell) {
      setDetail(shell);
      setDetailBodyPending(!cached);
      setDetailPreview(cached ? null : { title: shell.title, summary: summaryOf(id) });
      setDetailLoading(false);
    } else {
      setDetail(null);
      setDetailBodyPending(true);
      setDetailPreview(null);
      setDetailLoading(true);
    }
    if (cached && editAfterLoadRef.current === id) {
      // "Edit" on a note whose body is already cached: the editor opens in the same frame.
      editAfterLoadRef.current = null;
      setEditDraft(cached.content_md);
      setEditFolder(cached.folder ?? "");
      setEditFolderBase(cached.folder ?? "");
      setEditorTab("write");
      setEditError(null);
      setEditConflict(null);
      setEditing(true);
    }

    // The body and the discussion are asked for at the same time and painted in one commit, so a
    // fresh note never grows a section after it is already readable. The comments get a short
    // grace only: a slow comments endpoint may not hold the note itself back.
    const commentsSettled = commentsRequest
      ? Promise.race([
          commentsRequest,
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 250)),
        ])
      : Promise.resolve<CommentsFetch | null>(null);
    const [result, maybeComments] = await Promise.all([readDetail(id), commentsSettled]);
    if (detailReqRef.current !== reqId) return;
    if (maybeComments) {
      applyComments(maybeComments);
    } else if (commentsRequest) {
      // Still on the wire: it lands behind the drawn note and fades in as one block.
      void commentsRequest.then((fetched) => {
        if (detailReqRef.current === reqId) applyComments(fetched);
      });
    }
    if (result.status === "ok" && result.detail) {
      const loaded = result.detail;
      setInsightMd(loaded.insight_md ?? "");
      setInsightVersion(loaded.insight_version ?? null);
      setInsightUpdatedAt(loaded.insight_updated_at ?? null);
      // Repaint only when the answer differs from what is already on screen.
      setDetail((cur) => (cur && sameDetail(cur, loaded) ? cur : loaded));
      setDetailError(null);
      setDetailBodyPending(false);
      setDetailPreview(null);
      if (editAfterLoadRef.current === id) {
        editAfterLoadRef.current = null;
        setEditDraft(loaded.content_md);
        setEditFolder(loaded.folder ?? "");
        setEditFolderBase(loaded.folder ?? "");
        setEditorTab("write");
        setEditError(null);
        setEditConflict(null);
        setEditing(true);
      }
    } else if (result.status === "unchanged") {
      setDetailError(null);
      setDetailBodyPending(false);
      setDetailPreview(null);
      // A 304 still means "this note is here": an edit asked for on the way in opens now.
      if (editAfterLoadRef.current === id) {
        const shown = cached ?? cache.detailOf(id);
        editAfterLoadRef.current = null;
        if (shown) {
          setEditDraft(shown.content_md);
          setEditFolder(shown.folder ?? "");
          setEditFolderBase(shown.folder ?? "");
          setEditorTab("write");
          setEditError(null);
          setEditConflict(null);
          setEditing(true);
        }
      }
    } else if (result.status === "notfound") {
      editAfterLoadRef.current = null;
      setDetail(null);
      setDetailError("notfound");
      setDetailBodyPending(false);
      setDetailPreview(null);
    } else {
      // A failed fetch must never leave a blank pane behind, but a cached body stays readable.
      editAfterLoadRef.current = null;
      if (!cached) {
        setDetail(null);
        setDetailPreview(null);
      }
      setDetailError("error");
      setDetailBodyPending(false);
    }
    if (detailReqRef.current === reqId) setDetailLoading(false);
  };

  // Home: the whole list, no filter, no open note — one press from anywhere in a note.
  const goHome = () => {
    setStatsOpen(false);
    setSearch("");
    setSearchText("");
    setSearchOpen(false);
    setTagFilter(null);
    setFolderFilter(null);
    setActorFilter(null);
    setScope("all");
    setEditing(false);
    closeDetail();
    void loadList("", { scope: "all", folder: null, actor: null, tag: null });
  };

  /**
   * Everything that belongs to the open note, gone in one commit.
   *
   * Split out of `closeDetail` because the browser's own back button arrives here too: a popstate
   * that lands on the list must clear the pane without touching the address it just navigated to.
   */
  const clearDetailSurfaces = () => {
    detailReqRef.current++;
    openNoteIdRef.current = null;
    setEditorFull(false);
    setEditing(false);
    setSelectedId(null);
    setDetail(null);
    setDetailBodyPending(false);
    setDetailPreview(null);
    setDetailError(null);
    setDetailLoading(false);
  };

  /**
   * Leave the open note for the list.
   *
   * The address is replaced here, in the same frame, instead of popped with `history.back()`.
   * Back is asynchronous: its `popstate` landed after a delete or a sidebar press had already
   * loaded the list, and re-opened `/memo/:id` over it — the pane kept the deleted note's error
   * ("이 메모는 삭제되었거나 더 이상 존재하지 않습니다") while every folder press answered nothing.
   * The history entry count is the same either way; only the timing stops being a race.
   */
  const closeDetail = () => {
    clearDetailSurfaces();
    if (typeof window === "undefined" || !window.location.pathname.startsWith("/memo")) return;
    // Keep a query string the app was opened with; drop the note's address.
    window.history.replaceState({ ...(window.history.state ?? {}), memoId: null }, "", `/${window.location.search}`);
  };

  const handleSaveEdit = async () => {
    // Read once, at the press: the textarea is no longer React state at this level.
    const body = getDraftText("edit");
    if (!detail || !body.trim() || demoMode) return;
    setEditSaving(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/v1/pages/${detail.id}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: detail.version, content_md: body, folder: editFolder }),
      });
      if (res.ok) {
        // What we just wrote is what this note now is: keep the cache honest so the pane re-opens
        // instantly and the background revalidation (304) has nothing to correct.
        const saved = (await res.json().catch(() => ({}))) as {
          version?: number;
          folder?: string;
          pinned?: boolean;
          status?: string;
          updated_at?: string;
        };
        const prev = cache.detailOf(detail.id) ?? detail;
        cache.setDetail(detail.id, {
          ...prev,
          content_md: body,
          folder: saved.folder ?? editFolder,
          version: typeof saved.version === "number" ? saved.version : prev.version,
          pinned: saved.pinned ?? prev.pinned,
          status: saved.status ?? prev.status,
          updated_at: saved.updated_at ?? new Date().toISOString(),
        });
        setEditing(false);
        // Only re-open the saved note if the reader is still on it: a save that lands after they
        // moved to another note must not yank the pane back.
        if (openNoteIdRef.current === detail.id) await openDetail(detail.id);
        await loadList(search);
      } else if (res.status === 409) {
        // Optimistic lock lost: someone edited (or moved) this note first. Keep the draft and
        // pull the winning version in, so the difference is on screen next to the choice.
        const code = (await res.text().catch(() => "")).trim();
        if (code === "ERR|page_trashed") {
          setEditError(t("error.pageTrashed"));
          return;
        }
        setEditError(t("note.editConflict"));
        await reloadLatestEdit();
      } else if (res.status === 400) {
        // A body that is only frontmatter is refused as empty — say that instead of "try again".
        const code = (await res.text()).trim();
        setEditError(code === "ERR|empty_content" ? t("note.editEmpty") : t("note.editFailed"));
      } else {
        setEditError(statusMessage(res.status));
      }
    } catch {
      setEditError(t("note.editFailed"));
    } finally {
      setEditSaving(false);
    }
  };

  const reloadLatestEdit = async () => {
    if (!detail) return;
    // #16: this response belongs to the note that was open when the reload started. If the user
    // switches to another note meanwhile, a late answer must not replace that note's editor.
    const targetId = detail.id;
    try {
      const res = await fetch(`/api/v1/pages/${targetId}`, { headers: authHeaders() });
      // M3: only clear the conflict state when the reload actually succeeded — otherwise the
      // user would keep the stale draft with no warning and silently overwrite the newer note.
      if (!res.ok) return;
      const fresh = (await res.json()) as MemoDetail;
      if (openNoteIdRef.current !== targetId) return;
      // R1/#14: keep what the user typed instead of replacing it, and show the two side by side.
      const myDraft = getDraftText("edit");
      const myFolder = editFolder;
      // #15: only adopt the newest folder when the user never typed their own — otherwise their
      // intentional move would be silently undone by someone else's older change.
      const folderUntouched = myFolder.trim() === editFolderBase.trim();
      setDetail(fresh);
      setEditDraft(fresh.content_md ?? "");
      if (folderUntouched) {
        setEditFolder(fresh.folder ?? "");
        setEditFolderBase(fresh.folder ?? "");
      }
      setEditError(null);
      setEditing(true);
      if (myDraft.trim() && myDraft !== (fresh.content_md ?? "")) {
        setEditConflict({
          draft: myDraft,
          latest: fresh.content_md ?? "",
          folderMine: myFolder,
          folderTheirs: fresh.folder ?? "",
        });
      }
    } catch {
      // Network failure: leave the banner and the draft untouched.
    }
  };

  const applySearch = (q: string) => {
    setSearch(q);
    setTagFilter(null);
    void loadList(q, { tag: null });
  };

  const clearSearch = () => {
    setSearch("");
    setSearchText("");
    setTagFilter(null);
    void loadList("", { tag: null });
  };

  const toggleSearch = () => {
    if (searchOpen) {
      setSearchOpen(false);
      if (searchText || search) clearSearch();
      return;
    }
    setSearchOpen(true);
    setSearchText(search);
    window.setTimeout(() => searchRef.current?.focus(), 30);
  };

  useEffect(() => {
    const syncViewerRoute = () => setViewerTestRoute(viewerTestPath());
    window.addEventListener("popstate", syncViewerRoute);
    return () => window.removeEventListener("popstate", syncViewerRoute);
  }, []);

  /** Leave `/viewer-test` without a page load, so the view the reader picked takes the screen. */
  const leaveViewerTest = () => {
    if (viewerTestPath()) window.history.pushState(null, "", "/");
    // Same value -> React bails out, so an ordinary list load costs no extra render.
    setViewerTestRoute((open) => (open ? false : open));
  };

  /** Open the viewer-test page inside the app shell instead of reloading the whole app. */
  const openViewerTest = () => {
    setStatsOpen(false);
    if (typeof window !== "undefined" && !viewerTestPath()) window.history.pushState(null, "", "/viewer-test");
    setViewerTestRoute(true);
  };

  /**
   * A view switch is a request for the list, so an open note goes first.
   *
   * The sidebar's folder, actor and tag rows filtered the list underneath a note that stayed on
   * screen: the highlight moved, the pane did not, and the press read as "아무 반응 없음" (and a
   * deleted note's error stayed there for every press). One place closes the note; every
   * list-shaped action calls it.
   */
  const leaveOpenNote = () => {
    if (selectedId || (typeof window !== "undefined" && window.location.pathname.startsWith("/memo"))) {
      closeDetail();
    }
  };

  const toggleTag = (tag: string) => {
    leaveOpenNote();
    setStatsOpen(false);
    const next = tagFilter === tag ? null : tag;
    setTagFilter(next);
    // A tag is a list view. Pressing one on the activity timeline or the graph screen used to
    // leave the reader there (those scopes return before a list load) with a tag chip and no
    // memos — the count said 23, the screen showed nothing. Come back to the list for it.
    const nextScope: ViewScope = scope === "activity" || scope === "graph" ? "all" : scope;
    if (nextScope !== scope) setScope(nextScope);
    // The filter is re-run on the server, so it applies to every matching note, not just this page.
    void loadList(search, { scope: nextScope, tag: next });
  };

  // --- Organisation views: every switch reloads the list with its own scope -------------
  const applyScope = (next: ViewScope) => {
    leaveOpenNote();
    setStatsOpen(false);
    // The viewer-test page is a route: picking another view must leave it, or it keeps the screen
    // while the sidebar answers nothing ("먹통").
    leaveViewerTest();
    setScope(next);
    setTagFilter(null);
    if (next === "activity") {
      void loadActivity();
      return;
    }
    if (next === "graph") {
      // The graph screen fetches the whole workspace itself; the note list stays as it was.
      return;
    }
    void loadList(search, { scope: next, tag: null });
  };

  const selectFolder = (folder: string | null) => {
    leaveOpenNote();
    setStatsOpen(false);
    setFolderFilter(folder);
    setScope("all");
    setTagFilter(null);
    void loadList(search, { scope: "all", folder, tag: null });
  };

  const selectActor = (actor: string | null) => {
    leaveOpenNote();
    setStatsOpen(false);
    setActorFilter(actor);
    void loadList(search, { actor });
  };

  const toggleFolderCollapse = (path: string) => {
    setCollapsedFolders((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]));
  };

  const setMemoFlag = async (field: "pinned" | "status") => {
    if (!detail || demoMode || memoFlagBusyRef.current) return;
    // The request belongs to the note that was open when the button was pressed.
    const targetId = detail.id;
    const action =
      field === "pinned"
        ? detail.pinned
          ? "unpin"
          : "pin"
        : detail.status === "archived"
          ? "unarchive"
          : "archive";
    memoFlagBusyRef.current = true;
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/${action}`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (!res.ok) {
        showToast(statusMessage(res.status));
        return;
      }
      // The flag routes answer with the note's new version/flags — fold them into the cache so the
      // pane never flickers back to the state it had before the press.
      const saved = (await res.json().catch(() => ({}))) as {
        version?: number;
        pinned?: boolean;
        status?: string;
        updated_at?: string;
      };
      cache.patchDetail(targetId, (prev) => ({
        ...prev,
        version: typeof saved.version === "number" ? saved.version : prev.version,
        pinned: saved.pinned ?? prev.pinned,
        status: saved.status ?? prev.status,
        updated_at: saved.updated_at ?? prev.updated_at,
      }));
      if (openNoteIdRef.current === targetId) await openDetail(targetId);
      await loadList(search);
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      memoFlagBusyRef.current = false;
    }
  };

  // --- Checklist toggle from the rendered note (indexes task items in reading order) ---
  const toggleTaskAt = async (taskIndex: number) => {
    if (!detail || demoMode || taskBusyRef.current) return;
    // A checklist toggle rewrites the whole body, so two quick taps would race on the version:
    // one at a time, and always against the note it was pressed on.
    const targetId = detail.id;
    const lines = detail.content_md.split("\n");
    let seen = -1;
    let target = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(lines[i])) {
        seen++;
        if (seen === taskIndex) {
          target = i;
          break;
        }
      }
    }
    if (target < 0) return;
    lines[target] = lines[target].replace(/^(\s*[-*+]\s+\[)([ xX])(\])/, (_m, a: string, b: string, c: string) =>
      `${a}${b.trim() ? " " : "x"}${c}`,
    );
    const nextContent = lines.join("\n");
    taskBusyRef.current = true;
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: detail.version, content_md: nextContent }),
      });
      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as { version?: number; updated_at?: string };
        cache.patchDetail(targetId, (prev) => ({
          ...prev,
          content_md: nextContent,
          version: typeof saved.version === "number" ? saved.version : prev.version,
          updated_at: saved.updated_at ?? new Date().toISOString(),
        }));
        if (openNoteIdRef.current === targetId) await openDetail(targetId);
        await loadList(search);
      } else if (res.status === 409) {
        showToast(t("note.editConflict"));
      } else {
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      taskBusyRef.current = false;
    }
  };

  // --- Image paste / drop with client-side WebP compression -----------------------------
  const uploadImageFile = async (kind: EditorKind, file: File): Promise<boolean> => {
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return false;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return false;
    }
    setUploading(true);
    try {
      const result = await compressImage(file, { keepOriginal });
      const upload = new File([result.blob], result.name || file.name, { type: result.type || file.type });
      const form = new FormData();
      form.set("file", upload);
      const res = await fetch("/api/v1/files", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!res.ok) throw new Error(await res.text());
      const uploaded = (await res.json()) as { url: string; content_type: string };
      const safeName = (result.name || file.name).replace(/[[\]]/g, "");
      const markdown = /^image\//.test(uploaded.content_type)
        ? `![${safeName}](${uploaded.url})`
        : `[${safeName}](${uploaded.url})`;
      const value = editorValue(kind);
      const el = editorEl(kind);
      const start = el?.selectionStart ?? value.length;
      const end = el?.selectionEnd ?? value.length;
      applyEditorResult(kind, insertText(value, start, end, markdown));
      if (result.compressed) {
        showToast(
          `${t("img.compressed")} · ${formatBytes(result.originalBytes)} → ${formatBytes(result.bytes)} WebP`,
        );
      } else {
        showToast(t("attach.done"));
      }
      return true;
    } catch {
      showToast(t("attach.failed"));
      return false;
    } finally {
      setUploading(false);
    }
  };

  const handleEditorPaste = async (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
    if (files.length === 0) return;
    event.preventDefault();
    for (const file of files) await uploadImageFile(kind, file);
  };

  const handleEditorDrop = async (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    for (const file of files) {
      if (file.type.startsWith("image/")) await uploadImageFile(kind, file);
    }
  };

  const handleCreate = async () => {
    const content = getDraftText("draft");
    if (submitting || !content.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/ingest", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ content, ...(composerFolder.trim() ? { folder: composerFolder.trim() } : {}) }),
      });
      if (res.ok) {
        setDraft("");
        await loadList(search);
      } else {
        // A silent failure left the draft looking saved-but-lost; say what happened (M9).
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.createFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!detail) return;
    const targetId = detail.id;
    // The confirm dialog never outlives the answer. It used to stay open on a refused delete, and
    // its full-screen overlay swallowed every sidebar press after it (the workspace looked dead).
    setDeleteOpen(false);
    // What a deletion looks like on screen, whichever way the server said it happened.
    const trashed = async (version?: number) => {
      // The card under the pointer when the dialog closes must not warm this note: a warm read
      // of a trashed note answers 404 in the console for no reason.
      cache.markDeleted(targetId);
      cache.patchDetail(targetId, (prev) => ({
        ...prev,
        status: "trashed",
        version: typeof version === "number" ? version : prev.version,
      }));
      cache.forgetComments(targetId);
      closeDetail();
      await loadList(search);
      // A soft delete is reversible for as long as the toast lives: offer the way back instead
      // of making the reader open the trash dialog to undo a mis-tap.
      showToast(t("note.trashed"), { label: t("note.undo"), run: () => void restoreTrashed(targetId) });
    };
    try {
      const res = await fetch(`/api/v1/pages/${targetId}`, { method: "DELETE", headers: authHeaders() });
      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as { version?: number; deleted_at?: string };
        await trashed(saved.version);
        return;
      }
      // Already trashed elsewhere (404) or refused while it left anyway (409 on a write D1 applied):
      // the note is not coming back to this pane, so the list is the only truthful screen.
      if (res.status === 404 || (await pageGone(targetId))) {
        await trashed();
        return;
      }
      showToast(statusMessage(res.status));
    } catch {
      showToast(t("error.deleteFailed"));
    }
  };

  const handleInsight = async () => {
    if (!detail || insightLoading || detailBodyPending) return;
    const targetId = detail.id;
    setInsightLoading(true);
    try {
      const res = await fetch("/api/v1/app/insights", {
        method: "POST",
        headers: authHeaders(),
        // The server reads the note and stamps the version the insight describes, so the panel
        // can say whether it still matches the body after an edit.
        body: JSON.stringify({ memo_id: targetId }),
      });
      if (res.ok) {
        const j = await res.json();
        // The reader may have opened another note while the model was thinking; its insight
        // must not appear under this one.
        if (openNoteIdRef.current !== targetId) return;
        setInsightMd(j.summary || "");
        setInsightVersion(typeof j.insight_version === "number" ? j.insight_version : detail.version);
        setInsightUpdatedAt(typeof j.insight_updated_at === "string" ? j.insight_updated_at : new Date().toISOString());
        setDetail((cur) =>
          cur && cur.id === targetId
            ? {
                ...cur,
                insight_md: j.summary || "",
                insight_version: typeof j.insight_version === "number" ? j.insight_version : cur.version,
                insight_updated_at: typeof j.insight_updated_at === "string" ? j.insight_updated_at : null,
              }
            : cur,
        );
      } else {
        showToast(t("error.insightFailed"));
      }
    } catch {
      showToast(t("error.insightFailed"));
    } finally {
      setInsightLoading(false);
    }
  };

  const handleWikiClick = async (title: string) => {
    const res = await fetch(`/api/v1/query?q=${encodeURIComponent(title)}&limit=1`, { headers: authHeaders() });
    if (!res.ok) return;
    const j = await res.json();
    const hit = j.items?.[0];
    setWikiPreview({
      title,
      summary: hit ? hit.summary_l0 : "No matching note yet.",
    });
  };

  /**
   * Import the chosen markdown files.
   *
   * Returns whether anything was imported, so the dialog can say what happened instead of
   * closing on a failure. The list is accepted as Files too: the dialog holds the picked files in
   * its own state (so it can show what is about to be sent) rather than posting on `change`.
   */
  const handleImportFiles = async (fileList: FileList | File[] | null): Promise<boolean> => {
    const picked = Array.from(fileList ?? []);
    if (picked.length === 0) return false;
    const files: Array<{ path: string; content: string }> = [];
    for (const f of picked) {
      if (f.name.endsWith(".md") || f.name.endsWith(".txt")) {
        files.push({ path: f.name, content: await f.text() });
      }
    }
    if (files.length === 0) {
      showToast(t("import.none"));
      return false;
    }
    try {
      const res = await fetch("/api/v1/import", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ files }),
      });
      if (res.ok) {
        setImportOpen(false);
        await loadList(search);
        return true;
      }
      showToast(statusMessage(res.status));
      return false;
    } catch {
      showToast(t("error.importFailed"));
      return false;
    }
  };

  const exportObsidian = async () => {
    const res = await fetch("/api/v1/export/obsidian", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "braidlog-obsidian.zip";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const openStats = async () => {
    // The stats screen is a main-column view: it replaces the viewer-test route like any other.
    leaveOpenNote();
    leaveViewerTest();
    setStatsError(null);
    setStatsOpen(true);
    setStatsLoading(true);
    try {
      const r = await fetch("/api/v1/agent/stats", { headers: authHeaders() });
      if (r.ok) {
        setStatsRows((await r.json().catch(() => ({}))).agents ?? []);
        return;
      }
      // An empty table behind a refused request read as "no agents yet"; say which refusal it was.
      setStatsRows([]);
      setStatsError(r.status === 403 ? "forbidden" : "error");
    } catch {
      setStatsRows([]);
      setStatsError("error");
    } finally {
      setStatsLoading(false);
    }
  };

  // --- Copy helper: clipboard API first, hidden textarea fallback for older webviews ---
  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    }
  };

  // --- Invite / access management ---
  const loadTokens = async () => {
    setTokensLoading(true);
    setTokensError(false);
    try {
      const r = await fetch("/api/v1/tokens", { headers: authHeaders() });
      if (!r.ok) {
        setTokensError(true);
        return;
      }
      setTokens(((await r.json()).items ?? []) as TokenRow[]);
    } catch {
      // #17: "could not load" must look different from "there are no tokens".
      setTokensError(true);
    } finally {
      setTokensLoading(false);
    }
  };

  const openInvite = () => {
    setInviteOpen(true);
    setInviteMsg(null);
    setInviteOutput("");
    setInviteShare(null);
    if (myRole === "admin") void loadTokens();
  };

  const createInvite = async () => {
    if (inviteBusy) return;
    if (demoMode) {
      setInviteMsg({ kind: "err", text: t("invite.demoDisabled") });
      return;
    }
    const name = inviteName.trim();
    if (!name) {
      setInviteMsg({ kind: "err", text: t("invite.nameLabel") });
      return;
    }
    setInviteBusy(true);
    setInviteMsg(null);
    setInviteOutput("");
    setInviteShare(null);
    try {
      const res = await fetch("/api/v1/tokens", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ agent_id: name, role: inviteRole, expires_in_days: inviteExpiry }),
      });
      if (!res.ok) {
        const code = (await res.text()).trim();
        const text =
          code === "ERR|agent_exists"
            ? t("invite.agentExists")
            : code === "ERR|last_admin_protected"
              ? t("invite.lastAdmin")
              : t("invite.createFailed");
        setInviteMsg({ kind: "err", text });
        return;
      }
      const data = (await res.json()) as { token: string };
      const origin = window.location.origin;
      if (inviteKind === "human") {
        const link = `${origin}/#invite=${data.token}`;
        setInviteOutput(link);
        setInviteShare({ url: link, text: `${t("invite.title")} · Braidlog` });
        const ok = await copyText(link);
        // The token exists either way; if the clipboard is blocked, point at the box below
        // instead of reporting a failed creation the user would retry into `agent_exists`.
        setInviteMsg({ kind: "ok", text: ok ? t("invite.humanLinkCopied") : t("invite.copyManual") });
      } else {
        const prompt = agentOnboardingPrompt(origin, data.token);
        setInviteOutput(prompt);
        setInviteShare(null);
        const ok = await copyText(prompt);
        setInviteMsg({ kind: "ok", text: ok ? t("invite.agentPromptCopied") : t("invite.copyManual") });
      }
      setInviteName("");
      if (myRole === "admin") await loadTokens();
    } catch {
      setInviteMsg({ kind: "err", text: t("invite.createFailed") });
    } finally {
      setInviteBusy(false);
    }
  };

  const shareInvite = async () => {
    if (!inviteShare || !navigator.share) return;
    try {
      await navigator.share({ title: "Braidlog", text: inviteShare.text, url: inviteShare.url });
    } catch {
      // the user dismissed the share sheet
    }
  };

  const changeTokenRole = async (id: string, role: Role) => {
    try {
      const res = await fetch(`/api/v1/tokens/${id}`, {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ role }),
      });
      if (res.ok) {
        setTokens((prev) => prev.map((tk) => (tk.id === id ? { ...tk, role } : tk)));
        return;
      }
      const code = (await res.text()).trim();
      showToast(code === "ERR|last_admin_protected" ? t("invite.lastAdmin") : t("error.actionFailed"));
      await loadTokens();
    } catch {
      showToast(t("error.actionFailed"));
    }
  };

  const revokeToken = async (row: TokenRow) => {
    if (!window.confirm(t("invite.revokeConfirm"))) return;
    try {
      const res = await fetch(`/api/v1/tokens/${row.id}`, { method: "DELETE", headers: authHeaders() });
      if (res.ok) {
        setTokens((prev) => prev.filter((tk) => tk.id !== row.id));
        return;
      }
      const code = (await res.text()).trim();
      showToast(code === "ERR|last_admin_protected" ? t("invite.lastAdmin") : t("error.actionFailed"));
    } catch {
      showToast(t("error.actionFailed"));
    }
  };

  // --- Trash ---
  const openTrash = async () => {
    setTrashOpen(true);
    setTrashBusy(true);
    setTrashRows([]);
    try {
      const r = await fetch("/api/v1/trash", { headers: authHeaders() });
      if (r.ok) setTrashRows(((await r.json()).items ?? []) as TrashRow[]);
      else showToast(t("error.actionFailed"));
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      setTrashBusy(false);
    }
  };

  const restoreTrashed = async (id: string) => {
    setTrashBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${id}/restore`, { method: "POST", headers: authHeaders() });
      if (res.ok) {
        setTrashRows((prev) => prev.filter((row) => row.id !== id));
        showToast(t("trash.restored"));
        // A restored note's body may have changed in the trash, and comments cached before it
        // was deleted do not describe it any more.
        cache.clearDeleted(id);
        cache.forgetDetail(id);
        cache.forgetComments(id);
        await loadList(search);
      } else {
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      setTrashBusy(false);
    }
  };

  const purgeTrashed = async (id: string) => {
    if (!window.confirm(t("trash.purgeConfirm"))) return;
    setTrashBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${id}?hard=true`, { method: "DELETE", headers: authHeaders() });
      if (res.ok) {
        setTrashRows((prev) => prev.filter((row) => row.id !== id));
        cache.markDeleted(id);
        cache.forgetDetail(id);
        cache.forgetComments(id);
        await loadList(search);
      } else {
        showToast(t("error.actionFailed"));
      }
    } finally {
      setTrashBusy(false);
    }
  };

  // --- Version history ---
  const openHistory = async () => {
    if (!detail) return;
    // #16: note A's history must never land in note B's dialog.
    const targetId = detail.id;
    setHistoryOpen(true);
    setHistoryBusy(true);
    setHistoryRows([]);
    setHistoryPick(null);
    setHistoryCurrent(detail.version);
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/history`, { headers: authHeaders() });
      if (openNoteIdRef.current !== targetId) return;
      if (res.ok) {
        const data = await res.json();
        setHistoryRows((data.items ?? []) as HistoryRow[]);
        setHistoryCurrent(Number(data.current?.version ?? detail.version));
      } else {
        showToast(t("error.actionFailed"));
      }
    } catch {
      if (openNoteIdRef.current === targetId) showToast(t("error.actionFailed"));
    } finally {
      setHistoryBusy(false);
    }
  };

  const restoreVersion = async () => {
    if (!detail || !historyPick || demoMode) return;
    const snap = historyRows.find((row) => row.id === historyPick);
    if (!snap || snap.content == null) return;
    if (!window.confirm(t("history.restoreConfirm"))) return;
    setHistoryBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${detail.id}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: detail.version, content_md: snap.content }),
      });
      if (res.ok) {
        setHistoryOpen(false);
        showToast(t("history.restored"));
        // Restoring a version rewrites the body behind our back: drop the cached copy.
        cache.forgetDetail(detail.id);
        if (openNoteIdRef.current === detail.id) await openDetail(detail.id);
        await loadList(search);
      } else if (res.status === 409) {
        showToast(t("note.editConflict"));
        await openHistory();
      } else {
        showToast(t("error.actionFailed"));
      }
    } finally {
      setHistoryBusy(false);
    }
  };

  // --- Comments ---
  const postComment = async () => {
    if (!detail || demoMode || commentBusy || (!commentDraft.trim() && commentImages.length === 0)) return;
    // The request, the cache and the cleared draft all belong to the note the writer was on;
    // a reply that lands after they moved on is cached under *its* id and nowhere else.
    const targetId = detail.id;
    const text = [commentDraft.trim(), ...commentImages.map((src) => `![사진](${src})`)]
      .filter(Boolean)
      .join("\n");
    setCommentBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/comments`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ content: text }),
      });
      if (res.ok) {
        const data = (await res.json()) as { comment: CommentRow };
        // What we just wrote is the note's discussion now: keep the cache honest so reopening the
        // note paints this comment at 0ms instead of flashing it in again.
        const base = cache.commentsOf(targetId) ?? (openNoteIdRef.current === targetId ? comments : []);
        const next = [...base, data.comment];
        rememberComments(targetId, next);
        if (openNoteIdRef.current === targetId) {
          setComments(next);
          setCommentDraft("");
          setCommentImages([]);
        }
      } else {
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      setCommentBusy(false);
    }
  };

  // --- Markdown toolbar (composer + inline editor) ---
  const editorValue = (kind: EditorKind) => getDraftText(kind);
  const setEditorValue = (kind: EditorKind, next: string) => setDraftText(kind, next);
  const editorEl = (kind: EditorKind) => (kind === "draft" ? draftRef.current : editRef.current);

  const applyEditorResult = (kind: EditorKind, result: { text: string; selStart: number; selEnd: number }) => {
    setEditorValue(kind, result.text);
    const el = editorEl(kind);
    if (!el) return;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(result.selStart, result.selEnd);
    });
  };

  const runToolbarAction = (kind: EditorKind, action: "heading" | "bold" | "bullet" | "numbered" | "check" | "stamp") => {
    const el = editorEl(kind);
    const value = editorValue(kind);
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const result =
      action === "heading"
        ? toggleHeading(value, start, end)
        : action === "bold"
          ? wrapSelection(value, start, end, "**", "**", t("editor.bold"))
          : action === "bullet"
            ? prefixLines(value, start, end, () => "- ")
            : action === "numbered"
              ? prefixLines(value, start, end, (i) => `${i + 1}. `)
              : action === "check"
                ? prefixLines(value, start, end, () => "- [ ] ")
                : insertText(value, start, end, localStamp());
    applyEditorResult(kind, result);
  };

  const pickEditorFile = (kind: EditorKind) => {
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return;
    }
    setToolbarTarget(kind);
    toolbarFileRef.current?.click();
  };

  const handleEditorFile = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (toolbarFileRef.current) toolbarFileRef.current.value = "";
    if (!file) return;
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch("/api/v1/files", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!res.ok) throw new Error(await res.text());
      const uploaded = (await res.json()) as { url: string; content_type: string };
      const safeName = file.name.replace(/[[\]]/g, "");
      const markdown = /^image\//.test(uploaded.content_type)
        ? `![${safeName}](${uploaded.url})`
        : `[${safeName}](${uploaded.url})`;
      const kind = toolbarTarget;
      const value = editorValue(kind);
      const el = editorEl(kind);
      const start = el?.selectionStart ?? value.length;
      const end = el?.selectionEnd ?? value.length;
      applyEditorResult(kind, insertText(value, start, end, markdown));
      showToast(t("attach.done"));
    } catch {
      showToast(t("attach.failed"));
    }
  };


  const historyPreview = historyRows.find((row) => row.id === historyPick) ?? null;

  const headings = headingsOf(detail?.content_md ?? "");

  const statsSource = allItems.length > 0 ? allItems : items;

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    // #12: the workspace list is authoritative, and it now carries the same scope as the note
    // list, so a count always equals what pressing the tag shows.
    for (const row of globalTags) counts.set(row.tag, row.count);
    // The loaded page only fills in before the first answer (offline, first paint) — and never
    // under a narrowing filter, where a tag outside that scope would be promised notes its own
    // list cannot show (the archive, a folder or an actor filter).
    const unfiltered = scope === "all" && folderFilter === null && !actorFilter && !tagFilter;
    if (counts.size === 0 && unfiltered) {
      for (const item of statsSource) {
        for (const tag of tagsOf(item)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
  }, [statsSource, globalTags, scope, folderFilter, actorFilter, tagFilter]);

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of globalTags) map.set(row.tag, row.count);
    return map;
  }, [globalTags]);

  const visibleItems = useMemo<MemoSummary[]>(() => {
    const pendingQuery = searchOpen ? searchText.trim() : "";
    let rows: MemoSummary[];
    if (searchOpen && pendingQuery !== search) {
      const needle = pendingQuery.toLowerCase();
      rows = allItems.filter((item) => matchesListText(item, needle));
    } else {
      rows = scope === "pinned" ? items.filter((item) => Boolean(item.pinned)) : items;
    }
    if (folderFilter !== null) {
      // Narrow to the folder (and its descendants) only when the rows on hand actually cover it:
      // the server page for a newly tapped folder is already on its way, and an empty list for a
      // frame is worse than a steady one.
      const prefix = `${folderFilter}/`;
      const inFolder = rows.filter((item) => item.folder === folderFilter || (item.folder ?? "").startsWith(prefix));
      if (inFolder.length > 0) rows = inFolder;
    }
    return rows;
  }, [allItems, folderFilter, items, scope, search, searchOpen, searchText, tagFilter]);

  // Distinct actors across the loaded notes, with their kind: a person who writes here is a
  // person, not one more robot in the count.
  const actorKinds = useMemo(() => {
    const map = new Map<string, "human" | "agent">();
    for (const item of statsSource) {
      if (!item.last_actor || map.has(item.last_actor)) continue;
      map.set(item.last_actor, actorKind(item.last_actor, item.actor_kind));
    }
    return map;
  }, [statsSource]);
  const actorCounts = useMemo(() => {
    const counts = { human: 0, agent: 0 };
    for (const kind of actorKinds.values()) counts[kind] += 1;
    return counts;
  }, [actorKinds]);
  const agentTotal = actorCounts.agent;
  const humanTotal = actorCounts.human;
  const actorOptions = useMemo(
    () =>
      [...actorKinds.entries()]
        .map(([name, kind]) => ({ name, kind }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [actorKinds],
  );

  // What the shell reads: the screen's state, its handlers, and the derived values it draws.
  const readOnly = demoMode || myRole === "read";
  return { locale, setLocale, t, theme, setTheme, themeMenuOpen, setThemeMenuOpen, accountMenuOpen,
    setAccountMenuOpen, accountSub, setAccountSub, token, pwOpen, setPwOpen, pwCurrent, setPwCurrent, pwNext,
    setPwNext, pwConfirm, setPwConfirm, pwBusy, pwMsg, setPwMsg, dragMemoId, setDragMemoId, dropFolder,
    setDropFolder, dropTrash, setDropTrash, shareOpen, setShareOpen, shareBusy, shareInfo, commentAttachBusy,
    commentDropHot, setCommentDropHot, shareCopied, setShareCopied, shareState, sharePanelRef, toastAction, dismissToast, sessionKey, readOnly, statsError, pwPanelRef, detailPaneRef,
    drawerOverlayRef, toastRef, viewMode, setViewMode, items, workspaceTotal, listLoading, listError, totalNotes,
    nextCursor, loadingMore, search, setSearch, searchText, setSearchText, searchOpen, setSearchOpen, tagFilter,
    setTagFilter, scope, setScope, folders, folderPaths, foldersLoaded, folderFilter, setFolderFilter, collapsedFolders,
    actorFilter, setActorFilter, activityRows, activityLoading, activityError, lightbox, setLightbox, docPreview,
    setDocPreview, viewerTestRoute, openViewerTest, historyDiff, setHistoryDiff, inviteExpiry, setInviteExpiry, keepOriginal,
    setKeepOriginal, composerFolder, setComposerFolder, composerTab, setComposerTab, editFolder, setEditFolder,
    setEditFolderBase, editorTab, setEditorTab, uploading, selectedId, detail, detailLoading, detailError,
    submitting, demoMode, blobEnabled, drawerOpen, setDrawerOpen, dragX, setDragX, dragging, setDragging,
    swipeRef, prefetchDetail, detailBodyPending, detailPreview, detailContentRef, commentsFadeRef, outlineWidth,
    setOutlineWidth, mainRef, searchRef, insightMd, insightVersion, insightUpdatedAt, insightLoading, copied, setCopied, deleteOpen, setDeleteOpen,
    editing, setEditing, editSaving, editError, setEditError, editConflict,
    setEditConflict, wikiPreview, setWikiPreview, statsOpen, setStatsOpen, statsRows, statsLoading, importOpen, setImportOpen,
    myRole, myName, inviteOpen, setInviteOpen, inviteKind, setInviteKind, inviteName, setInviteName, inviteRole, setInviteRole,
    inviteBusy, inviteMsg, setInviteMsg, inviteOutput, setInviteOutput, inviteShare, setInviteShare, tokens, tokensLoading, tokensError, trashOpen,
    setTrashOpen, trashRows, trashBusy, historyOpen, setHistoryOpen, historyRows, historyCurrent, historyPick,
    setHistoryPick, historyBusy, comments, commentsLoading, commentsError, commentDraft, setCommentDraft,
    commentBusy, commentFileRef, commentImages, setCommentImages, toast, draftRef, editRef, toolbarFileRef, composerFull, setComposerFull,
    editorFull, setEditorFull, showToast, loadList, loadActivity, loadMore, signIn, signOut, changePassword,
    dropTargetProps, trashDropProps, openShare, setShareEnabled, shareUrl, attachCommentFiles, detailId,
    loadComments, drawerPanelRef, editAfterLoadRef, openDetailForEdit, openDetail, goHome, closeDetail,
    handleSaveEdit, reloadLatestEdit, applySearch, clearSearch, toggleSearch, toggleTag, applyScope, selectFolder,
    selectActor, toggleFolderCollapse, setMemoFlag, toggleTaskAt, handleEditorPaste, handleEditorDrop,
    handleCreate, handleDelete, handleInsight, handleWikiClick, handleImportFiles, exportObsidian, openStats,
    copyText, loadTokens, openInvite, createInvite, shareInvite, changeTokenRole, revokeToken, openTrash,
    restoreTrashed, purgeTrashed, openHistory, restoreVersion, postComment, runToolbarAction, pickEditorFile,
    handleEditorFile, historyPreview, headings, allTags, tagCounts, agentCount: agentTotal, humanCount: humanTotal, visibleItems, actorOptions };
}
