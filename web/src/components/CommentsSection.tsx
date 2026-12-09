/**
 * The discussion under a note: the comment list (photos live inline as data URIs, so prose and
 * pictures keep their order) and the input row with its camera button, drag-and-drop target and
 * the fade-in that only runs when the list lands late.
 */

import { useEffect, useRef } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { ImagePlus, MessageSquare, Send } from "lucide-react";
import type { createTranslator, Locale } from "../i18n";
import { actorKind } from "../lib/actor";
import { commentParts, formatStamp } from "../lib/note-utils";
import type { CommentRow } from "../types";

export interface CommentsSectionProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  detailId: string | null;
  comments: CommentRow[];
  commentsLoading: boolean;
  commentsError: boolean;
  commentsFadeRef: RefObject<HTMLDivElement>;
  loadComments: (memoId: string) => void;
  demoMode: boolean;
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
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
}

export function CommentsSection({
  t,
  locale,
  detailId,
  comments,
  commentsLoading,
  commentsError,
  commentsFadeRef,
  loadComments,
  demoMode,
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
  setLightbox,
}: CommentsSectionProps) {
  // One input bar: the textarea starts at a single line and grows with the writing, the way a
  // chat field does, instead of showing a fixed three-row box next to two round buttons.
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(24, el.scrollHeight))}px`;
  }, [commentDraft]);

  return (
                <section className="mt-6 border-t pt-4" style={{ borderColor: "var(--border)" }}>
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-bold" style={{ color: "var(--muted)" }}>
                    <MessageSquare className="size-3.5" />
                    {t("comments.title")} · {commentsLoading && comments.length === 0 ? "…" : comments.length}
                  </div>
                  <div ref={commentsFadeRef} className="flex flex-col gap-2" aria-busy={commentsLoading}>
                    {commentsError && (
                      <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--muted)" }}>
                        <span>{t("error.loadFailed")}</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (detailId) void loadComments(detailId);
                          }}
                          className="stitch-btn h-7 px-2.5 text-[12px]"
                          style={{ backgroundColor: "var(--surface-2)" }}
                        >
                          {t("common.retry")}
                        </button>
                      </div>
                    )}
                    {!commentsLoading && !commentsError && comments.length === 0 && (
                      <span className="text-xs" style={{ color: "var(--muted)" }}>
                        {t("comments.empty")}
                      </span>
                    )}
                    {comments.map((cm) => (
                      <article
                        key={cm.id}
                        // No per-item entrance: one card that slides in after the one above it is
                        // the "드드둑" cascade. The list as a whole arrives once, or not at all.
                        className="rounded-xl border p-2.5"
                        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
                      >
                        <div
                          className="mb-1 flex items-center justify-between gap-2 text-[12px]"
                          style={{ color: "var(--muted)" }}
                        >
                          <span className="truncate">
                            {actorKind(cm.author, cm.actor_kind) === "agent" ? "🤖" : "👤"} {cm.author}
                          </span>
                          <time className="stitch-tabular shrink-0" dateTime={cm.created_at}>
                            {formatStamp(cm.created_at, locale)}
                          </time>
                        </div>
                        <p className="whitespace-pre-wrap text-[13px] leading-relaxed">
                          {/* 이미지는 본문 안에 data URI로 들어간다: 본문/사진 순서를 그대로 보여준다. */}
                          {commentParts(cm.content).map((part, idx) =>
                            part.kind === "image" ? (
                              <img
                                key={idx}
                                src={part.value}
                                alt=""
                                // Decoded on the spot: a lazy data URI lands a beat after its card
                                // and stretches the card under the reader's thumb.
                                decoding="sync"
                                onClick={() => setLightbox({ src: part.value, alt: "" })}
                                className="my-1.5 block max-h-64 w-auto max-w-full cursor-zoom-in rounded-lg border"
                                style={{ borderColor: "var(--border)" }}
                              />
                            ) : (
                              <span key={idx}>{part.value}</span>
                            ),
                          )}
                        </p>
                      </article>
                    ))}
                  </div>
                  {demoMode ? (
                    <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>
                      {t("comments.demoDisabled")}
                    </p>
                  ) : (
                    <div
                      className={`mt-2 rounded-2xl border p-1.5 transition-colors ${
                        commentDropHot ? "ring-1 ring-[var(--accent)]" : ""
                      }`}
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                      onDragOver={(e) => {
                        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
                        e.preventDefault();
                        setCommentDropHot(true);
                      }}
                      onDragLeave={() => setCommentDropHot(false)}
                      onDrop={(e) => {
                        if (!e.dataTransfer.files.length) return;
                        e.preventDefault();
                        setCommentDropHot(false);
                        void attachCommentFiles(e.dataTransfer.files);
                      }}
                    >
                      <input
                        ref={commentFileRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          void attachCommentFiles(e.target.files);
                          e.currentTarget.value = "";
                        }}
                      />
                      {commentImages.length > 0 && (
                        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1 pt-0.5" aria-label={t("comments.attached")}>
                          {commentImages.map((src, idx) => (
                            <span
                              key={idx}
                              className="relative inline-flex items-center gap-1 rounded-lg border p-1 pr-7"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
                            >
                              <img src={src} alt="" className="size-9 rounded object-cover" />
                              <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                                {t("comments.attached")}
                              </span>
                              <button
                                type="button"
                                aria-label={t("comments.removePhoto")}
                                onClick={() => setCommentImages((images) => images.filter((_, i) => i !== idx))}
                                className="absolute right-0 top-0 grid size-7 place-items-center rounded-md hover:opacity-80"
                                style={{ color: "var(--muted)" }}
                              >
                                ✕
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex items-end gap-1">
                        <button
                          type="button"
                          onClick={() => commentFileRef.current?.click()}
                          disabled={commentAttachBusy}
                          aria-label={t("comments.attach")}
                          title={t("comments.attach")}
                          className="stitch-btn h-9 w-9 shrink-0 justify-center rounded-full disabled:opacity-40"
                          style={{ backgroundColor: "var(--surface-2)", color: "var(--muted)" }}
                        >
                          {commentAttachBusy ? <span className="text-[12px]">…</span> : <ImagePlus className="size-4" />}
                        </button>
                        <textarea
                          ref={areaRef}
                          rows={1}
                          value={commentDraft}
                          onChange={(e) => setCommentDraft(e.target.value)}
                          placeholder={commentDropHot ? t("comments.dropHere") : t("comments.placeholder")}
                          aria-label={t("comments.placeholder")}
                          className="min-h-9 min-w-0 flex-1 resize-none rounded-xl bg-transparent px-1.5 py-2 text-[13px] leading-relaxed outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        />
                        <button
                          type="button"
                          disabled={commentBusy || (!commentDraft.trim() && commentImages.length === 0)}
                          onClick={() => void postComment()}
                          aria-label={t("comments.send")}
                          title={t("comments.send")}
                          className="stitch-btn h-9 w-9 shrink-0 justify-center rounded-full text-white disabled:opacity-40"
                          style={{ backgroundColor: "var(--accent)" }}
                        >
                          <Send className="size-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </section>
  );
}

