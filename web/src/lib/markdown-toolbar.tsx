/**
 * The markdown toolbar shared by the composer and the note editor.
 *
 * It is presentational only: every button calls back into the workspace, which owns the drafts,
 * the text-area refs and the upload path. `kind` is passed through so the two editors can share
 * one component without sharing state.
 */

import { Bold, Clock, Hash, ImagePlus, List, ListChecks, ListOrdered, Maximize2, Minimize2 } from "lucide-react";
import type { createTranslator } from "../i18n";
import type { EditorKind } from "./editor";

export type ToolbarAction = "heading" | "bold" | "bullet" | "numbered" | "check" | "stamp";

export interface MarkdownToolbarProps {
  t: ReturnType<typeof createTranslator>;
  kind: EditorKind;
  full: boolean;
  demoMode: boolean;
  blobEnabled: boolean;
  onToggleFull: () => void;
  onAction: (action: ToolbarAction) => void;
  onPickFile: () => void;
}

export function MarkdownToolbar({
  t,
  full,
  demoMode,
  blobEnabled,
  onToggleFull,
  onAction,
  onPickFile,
}: MarkdownToolbarProps) {
    const fileBlocked = demoMode || !blobEnabled;
    const fileTitle = demoMode ? t("attach.disabledDemo") : !blobEnabled ? t("attach.unavailable") : t("editor.file");
    const btn =
      "stitch-btn h-11 w-11 min-w-0 justify-center p-0 hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";
    return (
      <div
        role="toolbar"
        aria-label={t("editor.toolbar")}
        className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5"
      >
        <button
          type="button"
          title={t("editor.heading")}
          aria-label={t("editor.heading")}
          onClick={() => onAction("heading")}
          className={btn}
        >
          <Hash className="size-4" />
        </button>
        <button
          type="button"
          title={fileTitle}
          aria-label={t("editor.file")}
          disabled={fileBlocked}
          onClick={onPickFile}
          className={btn}
        >
          <ImagePlus className="size-4" />
        </button>
        <button
          type="button"
          title={t("editor.bold")}
          aria-label={t("editor.bold")}
          onClick={() => onAction("bold")}
          className={btn}
        >
          <Bold className="size-4" />
        </button>
        <button
          type="button"
          title={t("editor.bullet")}
          aria-label={t("editor.bullet")}
          onClick={() => onAction("bullet")}
          className={btn}
        >
          <List className="size-4" />
        </button>
        <button
          type="button"
          title={t("editor.numbered")}
          aria-label={t("editor.numbered")}
          onClick={() => onAction("numbered")}
          className={btn}
        >
          <ListOrdered className="size-4" />
        </button>
        <button
          type="button"
          title={t("editor.checklist")}
          aria-label={t("editor.checklist")}
          onClick={() => onAction("check")}
          className={btn}
        >
          <ListChecks className="size-4" />
        </button>
        <button
          type="button"
          title={t("editor.timestamp")}
          aria-label={t("editor.timestamp")}
          onClick={() => onAction("stamp")}
          className={btn}
        >
          <Clock className="size-4" />
        </button>
        <button
          type="button"
          title={full ? t("editor.collapse") : t("editor.expand")}
          aria-label={full ? t("editor.collapse") : t("editor.expand")}
          aria-pressed={full}
          onClick={onToggleFull}
          className={btn}
        >
          {full ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
        </button>
      </div>
    );
}
