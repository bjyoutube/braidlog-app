/**
 * Braidlog — the workspace shell.
 *
 * This file is layout and routing only: which screen is on (a public share page, the sign-in form,
 * the workspace), and how each screen is drawn. The session — state, effects, handlers — lives in
 * `hooks/useWorkspace`, the screens themselves next door in `components/`, the note cache in
 * `hooks/useNoteCache`, and the pure helpers under `lib/` and `types.ts`.
 */

import { lazy, Suspense, useEffect } from "react";
import { ArrowLeft, Home, LayoutGrid, Menu, Palette, Search } from "lucide-react";
import { roleLabel } from "./lib/note-utils";
import { warmAppChunks, warmOnFirstInteraction } from "./lib/prefetch-chunks";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Sidebar } from "./components/Sidebar";
import { ActivityFeed, NoteFeed } from "./components/NoteFeed";
import { useWorkspace } from "./hooks/useWorkspace";
import { useSidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX } from "./hooks/useSidebarWidth";
import { THEMES } from "./types";

// The office/Hangul viewer is a large lazy chunk: a reader who never opens a document never
// downloads it (C1). The 390px viewer-test page rides on the same chunk.
const DocViewerDialog = lazy(() => import("./lib/doc-viewer"));
const ViewerTest = lazy(() => import("./lib/viewer-test"));

// Secondary screens and modals stay out of the entry chunk; idle/interaction warming loads them.
const Modals = lazy(() => import("./components/Modals").then((m) => ({ default: m.Modals })));
const NoteDetail = lazy(() => import("./components/NoteDetail").then((m) => ({ default: m.NoteDetail })));
const PublicNotePage = lazy(() => import("./components/NoteDetail").then((m) => ({ default: m.PublicNotePage })));
const GraphView = lazy(() => import("./lib/graph-view").then((m) => ({ default: m.GraphView })));
const LoginPanel = lazy(() => import("./components/LoginPanel").then((m) => ({ default: m.LoginPanel })));
// Stats is a screen of its own (a lazy chunk), not a dialog: the sidebar stays live while it is open.
const StatsView = lazy(() => import("./components/StatsView").then((m) => ({ default: m.StatsView })));

function PaneSkeleton({ label }: { label: string }) {
  return (
    <div
      className="mx-auto max-w-3xl rounded-2xl border p-4 sm:p-6"
      style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      aria-busy="true"
    >
      <div className="flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: "var(--border)" }}>
        <div className="sn2-skeleton h-3 w-36 rounded-full" />
        <div className="sn2-skeleton h-3 w-20 rounded-full" />
      </div>
      <div className="sn2-skeleton mt-4 h-6 w-2/3 rounded-lg" />
      <div className="mt-4 flex flex-col gap-2.5">
        {[94, 78, 88, 64, 36].map((width, i) => (
          <div key={i} className="sn2-skeleton h-3 rounded-full" style={{ width: `${width}%` }} />
        ))}
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

function GraphSkeleton({ label }: { label: string }) {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3" aria-busy="true">
      <div className="sn2-skeleton h-[3px] w-full rounded-full" />
      <div
        className="sn2-skeleton h-[320px] w-full rounded-2xl border"
        style={{ borderColor: "var(--border)" }}
      />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function App() {
  const sidebar = useSidebarWidth();
  const { locale, setLocale, t, theme, setTheme, themeMenuOpen, setThemeMenuOpen, accountMenuOpen,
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
    commentBusy, commentFileRef, toast, draftRef, editRef, toolbarFileRef, composerFull, setComposerFull,
    editorFull, setEditorFull, showToast, loadList, loadActivity, loadMore, signIn, signOut, changePassword,
    dropTargetProps, trashDropProps, openShare, setShareEnabled, shareUrl, attachCommentFiles, detailId,
    loadComments, drawerPanelRef, editAfterLoadRef, openDetailForEdit, openDetail, goHome, closeDetail,
    handleSaveEdit, reloadLatestEdit, applySearch, clearSearch, toggleSearch, toggleTag, applyScope, selectFolder,
    selectActor, toggleFolderCollapse, setMemoFlag, toggleTaskAt, handleEditorPaste, handleEditorDrop,
    handleCreate, handleDelete, handleInsight, handleWikiClick, handleImportFiles, exportObsidian, openStats,
    copyText, loadTokens, openInvite, createInvite, shareInvite, changeTokenRole, revokeToken, openTrash,
    restoreTrashed, purgeTrashed, openHistory, restoreVersion, postComment, runToolbarAction, pickEditorFile,
    handleEditorFile, historyPreview, headings, allTags, tagCounts, agentCount, humanCount, visibleItems, actorOptions,
    commentImages, setCommentImages } = useWorkspace();

  useEffect(() => {
    warmAppChunks();
    const stop = warmOnFirstInteraction();
    return stop;
  }, []);

  // Closing the mobile drawer also folds the account menu inside it: reopening the drawer used to
  // show the menu still expanded over the note the reader had just picked.
  useEffect(() => {
    if (!drawerOpen) {
      setAccountMenuOpen(false);
      setAccountSub("none");
    }
  }, [drawerOpen, setAccountMenuOpen, setAccountSub]);

  // A public share link (`/p/<token>`) is its own page: no workspace, no sign-in.
  const publicShareToken =
    typeof window !== "undefined"
      ? (window.location.pathname.match(/^\/p\/(shr_[A-Za-z0-9]+)\/?$/) ?? [])[1] ?? null
      : null;
  if (publicShareToken) {
    return (
      <ErrorBoundary t={t}>
        <Suspense fallback={<PaneSkeleton label={t("note.loading")} />}>
          <PublicNotePage token={publicShareToken} t={t} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // No credential (or one the server rejected): the person sees the sign-in form, never a
  // token box and never an empty workspace that looks like lost notes.
  if (!demoMode && (!token || listError === "auth")) {
    return (
      <ErrorBoundary t={t}>
        <Suspense fallback={<div className="h-dvh w-full" style={{ backgroundColor: "var(--bg)" }} />}>
          <LoginPanel t={t} onSignedIn={signIn} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <div key={sessionKey} className="flex h-dvh w-full overflow-hidden">
      <input
        ref={toolbarFileRef}
        type="file"
        className="hidden"
        onChange={(e) => void handleEditorFile(e.target.files)}
      />
      {/* Desktop Sidebar — its right edge is a drag handle, and the width is remembered. */}
      <aside
        id="sn2-sidebar"
        className="relative hidden shrink-0 flex-col border-r p-3 md:flex"
        style={{ backgroundColor: "var(--sidebar)", borderColor: "var(--border)", width: sidebar.width }}
      >
        <Sidebar
          t={t}
          locale={locale}
          setLocale={setLocale}
          theme={theme}
          setTheme={setTheme}
          accountMenuOpen={accountMenuOpen}
          setAccountMenuOpen={setAccountMenuOpen}
          accountSub={accountSub}
          setAccountSub={setAccountSub}
          myName={myName}
          myRole={myRole}
          signOut={signOut}
          setPwOpen={setPwOpen}
          setPwMsg={setPwMsg}
          setPwCurrent={setPwCurrent}
          setPwNext={setPwNext}
          setPwConfirm={setPwConfirm}
          openInvite={openInvite}
          openTrash={openTrash}
          exportObsidian={exportObsidian}
          setImportOpen={setImportOpen}
          workspaceTotal={workspaceTotal}
          totalNotes={totalNotes}
          agentCount={agentCount}
          humanCount={humanCount}
          allTags={allTags}
          tagCounts={tagCounts}
          scope={scope}
          selectedId={selectedId}
          closeDetail={closeDetail}
          setSearch={setSearch}
          setSearchText={setSearchText}
          setTagFilter={setTagFilter}
          setFolderFilter={setFolderFilter}
          setActorFilter={setActorFilter}
          setScope={setScope}
          loadList={loadList}
          applyScope={applyScope}
          openStats={openStats}
          openViewerTest={openViewerTest}
          setStatsOpen={setStatsOpen}
          statsOpen={statsOpen}
          folders={folders}
          foldersLoaded={foldersLoaded}
          folderPaths={folderPaths}
          folderFilter={folderFilter}
          selectFolder={selectFolder}
          collapsedFolders={collapsedFolders}
          toggleFolderCollapse={toggleFolderCollapse}
          dropTargetProps={dropTargetProps}
          dropFolder={dropFolder}
          dragMemoId={dragMemoId}
          actorOptions={actorOptions}
          actorFilter={actorFilter}
          selectActor={selectActor}
          tagFilter={tagFilter}
          toggleTag={toggleTag}
          trashDropProps={trashDropProps}
          dropTrash={dropTrash}
        />
        {/* Drag handle: 12px of grab area on the border, invisible until you reach for it. */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("sidebar.resize")}
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          aria-valuenow={sidebar.width}
          tabIndex={0}
          title={t("sidebar.resize")}
          onPointerDown={sidebar.startResize}
          onDoubleClick={sidebar.reset}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            sidebar.nudge(e.key === "ArrowLeft" ? -8 : 8);
          }}
          className="group absolute -right-1.5 top-0 z-20 hidden h-full w-3 cursor-col-resize touch-none md:block"
        >
          <span
            aria-hidden="true"
            className={`absolute left-1/2 top-1/2 h-8 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors ${
              sidebar.resizing ? "bg-[var(--accent)]" : "bg-transparent group-hover:bg-[var(--border)] group-focus-visible:bg-[var(--accent)]"
            }`}
          />
        </div>
      </aside>

      {/* Mobile Drawer (left swipe + outside tap, zero flash) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div ref={drawerOverlayRef} className="fixed inset-0 bg-black/45" onClick={() => setDrawerOpen(false)} />
          <div
            ref={drawerPanelRef}
            className="sn2-safe-top sn2-safe-bottom stitch-sidebar relative z-10 flex h-full w-[84%] max-w-[320px] flex-col border-r p-4 shadow-xl"
            style={{
              transform: dragX !== 0 ? `translateX(${dragX}px)` : undefined,
              transition: dragging ? "none" : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
            onTouchStart={(e) => {
              const tc = e.touches[0];
              if (!tc) return;
              swipeRef.current = { x: tc.clientX, y: tc.clientY, active: null };
              setDragging(false);
            }}
            onTouchMove={(e) => {
              const tc = e.touches[0];
              if (!tc) return;
              const dx = tc.clientX - swipeRef.current.x;
              const dy = tc.clientY - swipeRef.current.y;
              if (swipeRef.current.active === null) {
                if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
                swipeRef.current.active = Math.abs(dx) > Math.abs(dy) && dx < 0;
              }
              if (!swipeRef.current.active) return;
              setDragging(true);
              setDragX(Math.min(0, dx));
            }}
            onTouchEnd={() => {
              const close = swipeRef.current.active === true && dragX < -48;
              swipeRef.current.active = null;
              setDragging(false);
              if (close) {
                setDragX(-320);
                setDrawerOpen(false);
                window.setTimeout(() => setDragX(0), 250);
                return;
              }
              setDragX(0);
            }}
          >
            <Sidebar
              t={t}
              locale={locale}
              setLocale={setLocale}
              theme={theme}
              setTheme={setTheme}
              accountMenuOpen={accountMenuOpen}
              setAccountMenuOpen={setAccountMenuOpen}
              accountSub={accountSub}
              setAccountSub={setAccountSub}
              myName={myName}
              myRole={myRole}
              signOut={signOut}
              setPwOpen={setPwOpen}
              setPwMsg={setPwMsg}
              setPwCurrent={setPwCurrent}
              setPwNext={setPwNext}
              setPwConfirm={setPwConfirm}
              openInvite={openInvite}
              openTrash={openTrash}
              exportObsidian={exportObsidian}
              setImportOpen={setImportOpen}
              workspaceTotal={workspaceTotal}
              totalNotes={totalNotes}
              agentCount={agentCount}
              humanCount={humanCount}
              allTags={allTags}
              tagCounts={tagCounts}
              scope={scope}
              selectedId={selectedId}
              closeDetail={closeDetail}
              setSearch={setSearch}
              setSearchText={setSearchText}
              setTagFilter={setTagFilter}
              setFolderFilter={setFolderFilter}
              setActorFilter={setActorFilter}
              setScope={setScope}
              loadList={loadList}
              applyScope={applyScope}
              openStats={openStats}
              openViewerTest={openViewerTest}
          setStatsOpen={setStatsOpen}
              statsOpen={statsOpen}
              folders={folders}
          foldersLoaded={foldersLoaded}
              folderPaths={folderPaths}
              folderFilter={folderFilter}
              selectFolder={selectFolder}
              collapsedFolders={collapsedFolders}
              toggleFolderCollapse={toggleFolderCollapse}
              dropTargetProps={dropTargetProps}
              dropFolder={dropFolder}
              dragMemoId={dragMemoId}
              actorOptions={actorOptions}
              actorFilter={actorFilter}
              selectActor={selectActor}
              tagFilter={tagFilter}
              toggleTag={toggleTag}
              trashDropProps={trashDropProps}
              dropTrash={dropTrash}
              onClose={() => setDrawerOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className="sn2-safe-top sn2-safe-x flex h-14 shrink-0 items-center justify-between gap-2 border-b px-3 sm:px-4"
          style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
        >
          <div className="flex min-w-0 items-center gap-1">
            {!selectedId && (
              <div className="md:hidden">
                <button
                  type="button"
                  aria-label={t("menu.open")}
                  onClick={() => setDrawerOpen(true)}
                  className="stitch-btn h-11 w-11 hover:opacity-80"
                >
                  <Menu className="size-5" />
                </button>
              </div>
            )}
            {selectedId && detail ? (
              <>
                <button
                  type="button"
                  aria-label={t("note.back")}
                  onClick={closeDetail}
                  className="stitch-btn h-11 w-11 hover:opacity-80"
                >
                  <ArrowLeft className="size-5" />
                </button>
                <button
                  type="button"
                  aria-label={t("nav.home")}
                  title={t("nav.home")}
                  onClick={goHome}
                  className="stitch-btn h-11 w-11 hover:opacity-80"
                >
                  <Home className="size-[18px]" />
                </button>
                <span className="min-w-0 truncate py-1 text-[14px] font-semibold leading-[1.45]">{detail.title}</span>
              </>
            ) : (
              <>
                <span
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center"
                  style={{ color: "var(--muted)" }}
                  aria-hidden="true"
                >
                  <LayoutGrid className="size-[18px]" />
                </span>
                {/* The header names the screen that is actually open — a graph or activity view
                    titled "Notes" left the reader without a position indicator. */}
                <span className="truncate text-[15px] font-semibold">
                  {viewerTestRoute
                    ? t("viewer.testTitle")
                    : statsOpen
                    ? t("stats.title")
                    : scope === "graph"
                    ? t("graph.title")
                    : scope === "activity"
                      ? t("nav.activity")
                      : scope === "archived"
                        ? t("nav.archived")
                        : scope === "pinned"
                          ? t("nav.pinned")
                          : t("title.notes")}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1">
            {!selectedId && (
              <button
                type="button"
                aria-label={searchOpen ? t("search.close") : t("search.open")}
                aria-pressed={searchOpen}
                onClick={toggleSearch}
                className={`stitch-btn h-11 w-11 ${searchOpen ? "stitch-accent-soft" : "hover:opacity-80"}`}
              >
                <span className="relative inline-flex">
                  <Search className="size-[19px]" />
                  {search && (
                    <span
                      className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: "var(--accent)" }}
                    />
                  )}
                </span>
              </button>
            )}
            <div className="relative">
              <button
                type="button"
                aria-label={t("theme.label")}
                aria-expanded={themeMenuOpen}
                onClick={() => setThemeMenuOpen((v) => !v)}
                className="stitch-btn h-11 w-11 hover:opacity-80"
              >
                <Palette className="size-[19px]" />
              </button>
              {themeMenuOpen && (
                <div className="stitch-card absolute right-0 top-full z-40 mt-1.5 w-48 p-1.5 shadow-lg">
                  {THEMES.map((th) => (
                    <button
                      key={th.id}
                      type="button"
                      onClick={() => {
                        setTheme(th.id);
                        setThemeMenuOpen(false);
                      }}
                      className={`stitch-btn w-full min-h-11 justify-start px-2.5 py-1.5 text-left ${
                        theme === th.id ? "stitch-accent-soft" : "hover:opacity-80"
                      }`}
                    >
                      {locale === "ko" ? th.ko : th.en}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Edge to edge on a phone (the memo fills the screen), a comfortable gutter from `sm` up. */}
        <main ref={mainRef} className="sn2-safe-bottom min-h-0 flex-1 overflow-y-auto px-0 py-3 sm:px-6 sm:py-5">
          {viewerTestRoute ? (
            <ErrorBoundary t={t}>
            <Suspense fallback={<p className="text-xs" style={{ color: "var(--muted)" }}>{t("common.loadingMore")}</p>}>
              <ViewerTest
                locale={locale}
                labels={{
                  title: t("viewer.testTitle"),
                  hint: t("viewer.testHint"),
                  pick: t("viewer.pickFile"),
                  open: t("viewer.open"),
                  loading: t("viewer.loading"),
                  failed: t("viewer.failed"),
                  download: t("viewer.download"),
                  close: t("viewer.close"),
                  retry: t("common.retry"),
                }}
              />
            </Suspense>
            </ErrorBoundary>
          ) : !selectedId && statsOpen ? (
            <ErrorBoundary t={t}>
            <Suspense fallback={<PaneSkeleton label={t("stats.title")} />}>
              <StatsView
                t={t}
                locale={locale}
                rows={statsRows}
                error={statsError}
                loading={statsLoading}
                onRefresh={() => void openStats()}
                onBack={goHome}
              />
            </Suspense>
            </ErrorBoundary>
          ) : !selectedId && scope === "graph" ? (
            <ErrorBoundary t={t}>
            <Suspense fallback={<GraphSkeleton label={t("graph.loading")} />}>
              <GraphView
                token={token}
                locale={locale}
                labels={{
                  title: t("graph.title"),
                  subtitle: t("graph.subtitle"),
                  all: t("graph.all"),
                  wikilink: t("graph.wikilink"),
                  temporal: t("graph.temporal"),
                  empty: t("graph.empty"),
                  hint: t("graph.hint"),
                  refresh: t("graph.refresh"),
                  truncated: t("graph.truncated"),
                  history: t("graph.history"),
                  loading: t("graph.loading"),
                  error: t("graph.error"),
                  zoomIn: t("graph.zoomIn"),
                  zoomOut: t("graph.zoomOut"),
                  reset: t("graph.reset"),
                  nodesList: t("graph.nodesList"),
                  noEdgesTitle: t("graph.noEdgesTitle"),
                  noEdgesBody: t("graph.noEdgesBody"),
                  groupFolder: t("graph.groupFolder"),
                  groupTag: t("graph.groupTag"),
                  ungrouped: t("graph.ungrouped"),
                  backToList: t("graph.backToList"),
                  theme: t("graph.theme"),
                  themeText: t("graph.themeText"),
                  themeNeon: t("graph.themeNeon"),
                  themeFocus: t("graph.themeFocus"),
                  themeFlat: t("graph.themeFlat"),
                  fit: t("graph.fit"),
                  hint3d: t("graph.hint3d"),
                  loading3d: t("graph.loading3d"),
                  webglFailed: t("graph.webglFailed"),
                }}
                onOpenNote={(id) => void openDetail(id)}
                onBack={goHome}
                themeId={theme}
              />
            </Suspense>
            </ErrorBoundary>
          ) : !selectedId && scope === "activity" ? (
            <ActivityFeed
              t={t}
              locale={locale}
              activityRows={activityRows}
              activityLoading={activityLoading}
              activityError={activityError}
              loadActivity={loadActivity}
              openDetail={openDetail}
            />
          ) : !selectedId ? (
            <NoteFeed
              t={t}
              locale={locale}
              searchOpen={searchOpen}
              setSearchOpen={setSearchOpen}
              searchText={searchText}
              setSearchText={setSearchText}
              search={search}
              applySearch={applySearch}
              clearSearch={clearSearch}
              searchRef={searchRef}
              tagFilter={tagFilter}
              setTagFilter={setTagFilter}
              folderFilter={folderFilter}
              selectFolder={selectFolder}
              actorFilter={actorFilter}
              selectActor={selectActor}
              scope={scope}
              applyScope={applyScope}
              visibleItems={visibleItems}
              totalNotes={totalNotes}
              viewMode={viewMode}
              setViewMode={setViewMode}
              listError={listError}
              listLoading={listLoading}
              items={items}
              loadList={loadList}
              nextCursor={nextCursor}
              loadingMore={loadingMore}
              loadMore={loadMore}
              draftRef={draftRef}
              composerFolder={composerFolder}
              setComposerFolder={setComposerFolder}
              folderPaths={folderPaths}
              composerTab={composerTab}
              setComposerTab={setComposerTab}
              composerFull={composerFull}
              setComposerFull={setComposerFull}
              keepOriginal={keepOriginal}
              setKeepOriginal={setKeepOriginal}
              uploading={uploading}
              demoMode={demoMode}
              readOnly={readOnly}
              blobEnabled={blobEnabled}
              submitting={submitting}
              handleCreate={handleCreate}
              handleEditorPaste={handleEditorPaste}
              handleEditorDrop={handleEditorDrop}
              runToolbarAction={runToolbarAction}
              pickEditorFile={pickEditorFile}
              dragMemoId={dragMemoId}
              setDragMemoId={setDragMemoId}
              setDropFolder={setDropFolder}
              setDropTrash={setDropTrash}
              openDetail={openDetail}
              openDetailForEdit={openDetailForEdit}
              prefetchDetail={prefetchDetail}
              handleWikiClick={handleWikiClick}
              setLightbox={setLightbox}
            />
          ) : detail ? (
            <ErrorBoundary t={t}>
            <Suspense fallback={<PaneSkeleton label={t("note.loading")} />}>
              <NoteDetail
                t={t}
                locale={locale}
                detail={detail}
                demoMode={demoMode}
                readOnly={readOnly}
                blobEnabled={blobEnabled}
                detailBodyPending={detailBodyPending}
                detailPreview={detailPreview}
                detailError={detailError}
                copied={copied}
                setCopied={setCopied}
                copyText={copyText}
                setMemoFlag={setMemoFlag}
                openDetail={openDetail}
                openShare={openShare}
                openHistory={openHistory}
                handleInsight={handleInsight}
                insightLoading={insightLoading}
                insightMd={insightMd}
                insightVersion={insightVersion}
                insightUpdatedAt={insightUpdatedAt}
                setDeleteOpen={setDeleteOpen}
                editing={editing}
                setEditing={setEditing}
                editFolder={editFolder}
                setEditFolder={setEditFolder}
                setEditFolderBase={setEditFolderBase}
                editSaving={editSaving}
                editError={editError}
                setEditError={setEditError}
                editConflict={editConflict}
                setEditConflict={setEditConflict}
                editorTab={editorTab}
                setEditorTab={setEditorTab}
                editorFull={editorFull}
                setEditorFull={setEditorFull}
                keepOriginal={keepOriginal}
                setKeepOriginal={setKeepOriginal}
                editAfterLoadRef={editAfterLoadRef}
                handleSaveEdit={handleSaveEdit}
                reloadLatestEdit={reloadLatestEdit}
                handleEditorPaste={handleEditorPaste}
                handleEditorDrop={handleEditorDrop}
                runToolbarAction={runToolbarAction}
                pickEditorFile={pickEditorFile}
                showToast={showToast}
                detailPaneRef={detailPaneRef}
                detailContentRef={detailContentRef}
                headings={headings}
                outlineWidth={outlineWidth}
                setOutlineWidth={setOutlineWidth}
                mainRef={mainRef}
                handleWikiClick={handleWikiClick}
                toggleTaskAt={toggleTaskAt}
                setLightbox={setLightbox}
                setDocPreview={setDocPreview}
                setFolderFilter={setFolderFilter}
                setScope={setScope}
                closeDetail={closeDetail}
                loadList={loadList}
                search={search}
                detailId={detailId}
                loadComments={loadComments}
                comments={comments}
                commentsLoading={commentsLoading}
                commentsError={commentsError}
                commentsFadeRef={commentsFadeRef}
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
                editRef={editRef}
                />
            </Suspense>
            </ErrorBoundary>
          ) : selectedId ? (
            detailLoading ? (
              // Cold entry (a deep link into a note the list has not loaded yet): the pane's shape,
              // not a centered "loading…" sentence, so the screen never looks like it went away.
              <PaneSkeleton label={t("note.loading")} />
            ) : (
            <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
              <span className="text-[13px]" style={{ color: "var(--muted)" }}>
                {detailError === "notfound" ? t("error.noteNotFound") : t("error.loadFailed")}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={closeDetail}
                  className="stitch-btn h-9 px-3 text-xs"
                  style={{ backgroundColor: "var(--surface-2)" }}
                >
                  {t("note.back")}
                </button>
                <button
                  type="button"
                  onClick={() => void openDetail(selectedId)}
                  className="stitch-btn h-9 px-3 text-xs text-white"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {t("common.retry")}
                </button>
              </div>
            </div>
            )
          ) : null}
        </main>
      </div>

      {/* C1: in-browser office/PDF/Hangul preview for a note attachment. */}
      {docPreview && (
        <Suspense fallback={null}>
          <DocViewerDialog
            open
            url={docPreview.url}
            name={docPreview.name}
            locale={locale}
            labels={{
              loading: t("viewer.loading"),
              failed: t("viewer.failed"),
              download: t("viewer.download"),
              close: t("viewer.close"),
              retry: t("common.retry"),
            }}
            onClose={() => setDocPreview(null)}
          />
        </Suspense>
      )}

      <Suspense fallback={null}>
        <Modals
          t={t}
          locale={locale}
          roleOf={(role) => roleLabel(role, t)}
          lightbox={lightbox}
          setLightbox={setLightbox}
          deleteOpen={deleteOpen}
          setDeleteOpen={setDeleteOpen}
          handleDelete={handleDelete}
          wikiPreview={wikiPreview}
          setWikiPreview={setWikiPreview}
          shareOpen={shareOpen}
          setShareOpen={setShareOpen}
          shareBusy={shareBusy}
          shareInfo={shareInfo}
          shareState={shareState}
          retryShare={openShare}
          shareUrl={shareUrl}
          setShareEnabled={setShareEnabled}
          copyText={copyText}
          shareCopied={shareCopied}
          setShareCopied={setShareCopied}
          sharePanelRef={sharePanelRef}
          pwOpen={pwOpen}
          setPwOpen={setPwOpen}
          pwCurrent={pwCurrent}
          setPwCurrent={setPwCurrent}
          pwNext={pwNext}
          setPwNext={setPwNext}
          pwConfirm={pwConfirm}
          setPwConfirm={setPwConfirm}
          pwMsg={pwMsg}
          pwBusy={pwBusy}
          changePassword={changePassword}
          pwPanelRef={pwPanelRef}
          inviteOpen={inviteOpen}
          setInviteOpen={setInviteOpen}
          demoMode={demoMode}
          inviteName={inviteName}
          setInviteName={setInviteName}
          inviteRole={inviteRole}
          setInviteRole={setInviteRole}
          inviteExpiry={inviteExpiry}
          setInviteExpiry={setInviteExpiry}
          inviteBusy={inviteBusy}
          createInvite={createInvite}
          inviteMsg={inviteMsg}
          setInviteMsg={setInviteMsg}
          inviteOutput={inviteOutput}
          inviteKind={inviteKind}
          setInviteKind={setInviteKind}
          setInviteOutput={setInviteOutput}
          setInviteShare={setInviteShare}
          inviteShare={inviteShare}
          shareInvite={shareInvite}
          myRole={myRole}
          tokens={tokens}
          tokensLoading={tokensLoading}
          tokensError={tokensError}
          loadTokens={loadTokens}
          changeTokenRole={changeTokenRole}
          revokeToken={revokeToken}
          trashOpen={trashOpen}
          setTrashOpen={setTrashOpen}
          trashBusy={trashBusy}
          trashRows={trashRows}
          restoreTrashed={restoreTrashed}
          purgeTrashed={purgeTrashed}
          historyOpen={historyOpen}
          setHistoryOpen={setHistoryOpen}
          historyBusy={historyBusy}
          historyRows={historyRows}
          historyCurrent={historyCurrent}
          historyPick={historyPick}
          setHistoryPick={setHistoryPick}
          historyDiff={historyDiff}
          setHistoryDiff={setHistoryDiff}
          historyPreview={historyPreview}
          restoreVersion={restoreVersion}
          detail={detail}
          handleWikiClick={handleWikiClick}
          importOpen={importOpen}
          setImportOpen={setImportOpen}
          handleImportFiles={handleImportFiles}
          toast={toast}
          toastRef={toastRef}
          toastAction={toastAction}
          dismissToast={dismissToast}
        />
      </Suspense>
    </div>
  );
}
