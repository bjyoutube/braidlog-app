/**
 * The markdown toolbar shared by the composer and the inline editor: wrapping the selection,
 * inserting a stamp, and attaching a file as an image or a link. The drafts themselves live
 * outside React (`lib/draft-store`), so these are plain actions over the two textareas.
 */
import type { Dispatch, RefObject, SetStateAction } from "react";
import { insertText, localStamp, prefixLines, toggleHeading, wrapSelection, type EditorKind } from "../../lib/editor";
import { getDraftText, setDraftText } from "../../lib/draft-store";
import type { createTranslator } from "../../i18n";

export interface EditorDeps {
  blobEnabled: boolean;
  demoMode: boolean;
  draftRef: RefObject<HTMLTextAreaElement>;
  editRef: RefObject<HTMLTextAreaElement>;
  setToolbarTarget: Dispatch<SetStateAction<EditorKind>>;
  showToast: (message: string, action?: { label: string; run: () => void }) => void;
  t: ReturnType<typeof createTranslator>;
  token: string;
  toolbarFileRef: RefObject<HTMLInputElement>;
  toolbarTarget: EditorKind;
}

export function useEditorActions(deps: EditorDeps) {
  const {
    blobEnabled, demoMode, draftRef, editRef, setToolbarTarget, showToast, t, token,
    toolbarFileRef, toolbarTarget,
  } = deps;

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

  return { editorValue, setEditorValue, editorEl, applyEditorResult, runToolbarAction, pickEditorFile, handleEditorFile };
}
