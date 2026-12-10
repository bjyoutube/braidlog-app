/**
 * The composer: write/preview switch, folder, image paste/drop, markdown toolbar and send.
 *
 * It is its own component because the draft text is the one thing on this screen that changes at
 * typing speed. The text lives in `lib/draft-store`, which only this component subscribes to, so
 * a long paste re-renders this card — not the sidebar tree or the note list beside it. That was
 * the "글이 긴거 올리니 랙" report: `draft` used to be state at the `App` root.
 *
 * The workspace still owns the handlers (upload, toolbar, submit) because they share the token,
 * the toast and the list reload; they read the draft from the store when they run.
 */

import type { ClipboardEvent as ReactClipboardEvent, Dispatch, DragEvent as ReactDragEvent, RefObject, SetStateAction } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Send } from "lucide-react";
import type { createTranslator } from "../i18n";
import { useDraftText } from "../lib/draft-store";
import type { EditorKind } from "../lib/editor";
import { MarkdownView } from "../lib/markdown";
import { MarkdownToolbar, type ToolbarAction } from "../lib/markdown-toolbar";

export interface NoteComposerProps {
  t: ReturnType<typeof createTranslator>;
  readOnly: boolean;
  demoMode: boolean;
  blobEnabled: boolean;
  uploading: boolean;
  submitting: boolean;
  composerFolder: string;
  setComposerFolder: Dispatch<SetStateAction<string>>;
  /** Every folder path in the workspace, offered as autocomplete. */
  folderPaths: string[];
  composerTab: "write" | "preview";
  setComposerTab: Dispatch<SetStateAction<"write" | "preview">>;
  composerFull: boolean;
  setComposerFull: Dispatch<SetStateAction<boolean>>;
  draftRef: RefObject<HTMLTextAreaElement>;
  keepOriginal: boolean;
  setKeepOriginal: Dispatch<SetStateAction<boolean>>;
  handleCreate: () => void;
  handleEditorPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  handleEditorDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  runToolbarAction: (kind: EditorKind, action: ToolbarAction) => void;
  pickEditorFile: (kind: EditorKind) => void;
  handleWikiClick: (title: string) => void;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
}

export function NoteComposer({
  t,
  readOnly,
  demoMode,
  blobEnabled,
  uploading,
  submitting,
  composerFolder,
  setComposerFolder,
  folderPaths,
  composerTab,
  setComposerTab,
  composerFull,
  setComposerFull,
  draftRef,
  keepOriginal,
  setKeepOriginal,
  handleCreate,
  handleEditorPaste,
  handleEditorDrop,
  runToolbarAction,
  pickEditorFile,
  handleWikiClick,
  setLightbox,
}: NoteComposerProps) {
  const [draft, setDraft] = useDraftText("draft");
  // Read once per change instead of once per keystroke: the picture toggle only cares whether
  // the draft holds an image, not where it is.
  const hasImage = useMemo(() => /!\[[^\]]*\]\(/.test(draft), [draft]);
  // An empty composer is a compact 76 px line so the feed stays the page; focusing it opens a
  // 160 px writing box and the box then follows the text it holds, up to 60vh. Blurring an
  // empty composer folds it back. Heights are measured in one animation frame per keystroke,
  // and only `min-height` is transitioned — the content height must track typing instantly or
  // the caret trails the text (the "글이 긴거 올리니 랙" class of complaint).
  const [focused, setFocused] = useState(false);
  const expanded = composerFull || focused || draft.trim().length > 0;
  const heightFrame = useRef<number | null>(null);
  const syncComposerHeight = () => {
    const el = draftRef.current;
    if (!el) return;
    if (composerFull) {
      el.style.height = "";
      el.style.overflowY = "";
      return;
    }
    const floor = expanded ? 160 : 76;
    const ceiling = typeof window === "undefined" ? 420 : Math.max(floor, Math.round(window.innerHeight * 0.6));
    // `auto` (and no min-height) first so a shrunken draft reports its real content height, not
    // the old box's floor: `scrollHeight` never drops below the element's own height, so with
    // `min-height: 160px` still in place an empty composer measured 160 and the height stayed
    // pinned after the blur ("글이 짧으면 짧게" never happened).
    // The min-height transition would otherwise animate our temporary 0px instead of applying
    // it, and `scrollHeight` would still read the old floor (an empty box measured 160).
    const previousMin = el.style.minHeight;
    const previousTransition = el.style.transition;
    el.style.transition = "none";
    el.style.height = "auto";
    el.style.minHeight = "0px";
    const border = Math.max(0, el.offsetHeight - el.clientHeight);
    const content = el.scrollHeight + border;
    el.style.minHeight = previousMin;
    el.style.transition = previousTransition;
    if (content > floor) {
      el.style.height = `${Math.min(content, ceiling)}px`;
      el.style.overflowY = content > ceiling ? "auto" : "hidden";
    } else {
      // Let `min-height` own the size: its transition is what animates focus/blur.
      el.style.height = "";
      el.style.overflowY = "hidden";
    }
  };
  const queueComposerHeight = () => {
    if (typeof requestAnimationFrame !== "function") return;
    if (heightFrame.current !== null) cancelAnimationFrame(heightFrame.current);
    heightFrame.current = requestAnimationFrame(() => {
      heightFrame.current = null;
      syncComposerHeight();
    });
  };
  useLayoutEffect(() => {
    if (composerTab !== "write") return;
    syncComposerHeight();
    return () => {
      if (heightFrame.current !== null) {
        cancelAnimationFrame(heightFrame.current);
        heightFrame.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, composerFull, composerTab]);
  useEffect(() => {
    if (composerTab === "write") queueComposerHeight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  return (
    <fieldset disabled={readOnly} className={readOnly ? "hidden" : "contents"}>
      <div
        className={
          composerFull
            ? "stitch-card fixed inset-0 z-40 flex flex-col gap-2 rounded-none p-3 sm:p-4"
            : "stitch-card mx-3 p-3.5 sm:mx-0"
        }
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label={t("editor.mode")}
            className="flex h-9 shrink-0 items-center gap-0.5 rounded-lg p-0.5"
            style={{ backgroundColor: "var(--surface-2)" }}
          >
            {(["write", "preview"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                aria-pressed={composerTab === tab}
                onClick={() => setComposerTab(tab)}
                // A filled pill, not `stitch-accent-soft`: that class brings its own
                // border, which drew a box inside a box on the segmented control.
                className="h-8 rounded-md px-3 text-[12px] font-medium transition-colors"
                style={
                  composerTab === tab
                    ? { backgroundColor: "var(--surface)", color: "var(--accent-soft-text)", boxShadow: "0 1px 2px rgba(0,0,0,0.18)" }
                    : { color: "var(--muted)" }
                }
              >
                {tab === "write" ? t("editor.write") : t("editor.preview")}
              </button>
            ))}
          </div>
          <input
            value={composerFolder}
            onChange={(e) => setComposerFolder(e.target.value)}
            placeholder={t("note.folderPlaceholder")}
            aria-label={t("note.folderPlaceholder")}
            list={folderPaths.length > 0 ? "sn2-folder-suggestions" : undefined}
            autoComplete="off"
            className="h-9 min-w-0 flex-1 rounded-lg border px-2.5 text-[12px] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
          />
          {folderPaths.length > 0 && (
            <datalist id="sn2-folder-suggestions">
              {folderPaths.filter(Boolean).map((path) => (
                <option key={path} value={path} />
              ))}
            </datalist>
          )}
          {/* Only meaningful once this draft carries a picture: a permanent checkbox on
              the top bar read as a setting the reader had to understand up front. */}
          {hasImage && (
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
          )}
        </div>
        {composerTab === "write" ? (
          <textarea
            ref={draftRef}
            rows={composerFull ? 20 : 3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onPaste={(e) => void handleEditorPaste("draft", e)}
            onDrop={(e) => void handleEditorDrop("draft", e)}
            placeholder={t("composer.placeholder")}
            style={{
              wordBreak: "keep-all",
              overflowWrap: "normal",
              ...(composerFull ? {} : { minHeight: expanded ? 160 : 76, maxHeight: "60vh", transition: "min-height 160ms ease" }),
            }}
            className={`w-full resize-none rounded bg-transparent text-[14px] leading-relaxed outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              composerFull ? "min-h-0 flex-1 overflow-y-auto" : "overflow-hidden"
            }`}
          />
        ) : (
          <div
            className={`min-h-[72px] overflow-y-auto rounded-lg border p-2.5 ${
              composerFull ? "min-h-0 flex-1" : ""
            }`}
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
          >
            {draft.trim() ? (
              <MarkdownView
                content={draft}
                onWikiClick={handleWikiClick}
                onImageClick={(src, alt) => setLightbox({ src, alt })}
              />
            ) : (
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                {t("editor.previewEmpty")}
              </span>
            )}
          </div>
        )}
        <div className="mt-1.5 flex flex-nowrap items-center justify-between gap-2 sm:mt-2">
          <div className="min-w-0 flex-1">
            <MarkdownToolbar
              t={t}
              kind="draft"
              full={composerFull}
              demoMode={demoMode}
              blobEnabled={blobEnabled}
              onToggleFull={() => setComposerFull((v) => !v)}
              onAction={(action) => runToolbarAction("draft", action)}
              onPickFile={() => pickEditorFile("draft")}
            />
          </div>
          <span className="hidden min-w-0 truncate text-xs sm:inline" style={{ color: "var(--muted)" }}>
            {uploading
              ? t("attach.uploading")
              : demoMode
                ? t("attach.disabledDemo")
                : !blobEnabled
                  ? t("attach.unavailable")
                  : t("editor.pasteHint")}
          </span>
          <button
            type="button"
            disabled={submitting || !draft.trim()}
            onClick={handleCreate}
            aria-label={t("composer.submit")}
            title={t("composer.submit")}
            className="ml-0.5 grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-full text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <Send className="size-4" />
          </button>
        </div>
      </div>
    </fieldset>
  );
}
