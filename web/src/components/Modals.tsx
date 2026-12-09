/**
 * Every overlay in the workspace: the image lightbox, delete/wiki/share/password/invite/trash/
 * history/import/stats dialogs and the toast.
 *
 * They are all controlled: the workspace owns whether each one is open (its layout effect replays
 * the entrance motion from those flags) and an overlay only draws itself and calls back. Nothing
 * here decides to open anything on its own.
 */

import { useEffect, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { Copy, Globe, Lock, RotateCcw, Share2, Sparkles, Trash2, UserPlus, X } from "lucide-react";
import type { createTranslator, Locale } from "../i18n";
import { lineDiff } from "../lib/diff";
import { MarkdownView } from "../lib/markdown";
import { actorKind } from "../lib/actor";
import { formatStamp } from "../lib/note-utils";
import type { HistoryRow, MemoDetail, Role, TokenRow, TrashRow } from "../types";

export interface ModalsProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;

  /** A role's localized name — used by the invite and token rows. */
  roleOf: (role: Role) => string;

  lightbox: { src: string; alt: string } | null;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;

  deleteOpen: boolean;
  setDeleteOpen: Dispatch<SetStateAction<boolean>>;
  handleDelete: () => void;

  wikiPreview: { title: string; summary: string } | null;
  setWikiPreview: Dispatch<SetStateAction<{ title: string; summary: string } | null>>;

  shareOpen: boolean;
  setShareOpen: Dispatch<SetStateAction<boolean>>;
  shareBusy: boolean;
  shareInfo: { shared: boolean; token?: string; path?: string } | null;
  shareState: "loading" | "ready" | "error";
  retryShare: () => void;
  shareUrl: string;
  setShareEnabled: (enabled: boolean) => void;
  copyText: (text: string) => Promise<boolean>;
  shareCopied: boolean;
  setShareCopied: Dispatch<SetStateAction<boolean>>;
  sharePanelRef: RefObject<HTMLDivElement>;

  pwOpen: boolean;
  setPwOpen: Dispatch<SetStateAction<boolean>>;
  pwCurrent: string;
  setPwCurrent: Dispatch<SetStateAction<string>>;
  pwNext: string;
  setPwNext: Dispatch<SetStateAction<string>>;
  pwConfirm: string;
  setPwConfirm: Dispatch<SetStateAction<string>>;
  pwMsg: { kind: "ok" | "err"; text: string } | null;
  pwBusy: boolean;
  changePassword: () => void;
  pwPanelRef: RefObject<HTMLDivElement>;

  inviteOpen: boolean;
  setInviteOpen: Dispatch<SetStateAction<boolean>>;
  demoMode: boolean;
  inviteName: string;
  setInviteName: Dispatch<SetStateAction<string>>;
  inviteRole: Role;
  setInviteRole: Dispatch<SetStateAction<Role>>;
  inviteExpiry: number;
  setInviteExpiry: Dispatch<SetStateAction<number>>;
  inviteBusy: boolean;
  createInvite: () => void;
  inviteMsg: { kind: "ok" | "err"; text: string } | null;
  setInviteMsg: Dispatch<SetStateAction<{ kind: "ok" | "err"; text: string } | null>>;
  inviteOutput: string;
  setInviteOutput: Dispatch<SetStateAction<string>>;
  setInviteShare: Dispatch<SetStateAction<{ url: string; text: string } | null>>;
  inviteKind: "human" | "agent";
  setInviteKind: Dispatch<SetStateAction<"human" | "agent">>;
  inviteShare: { url: string; text: string } | null;
  shareInvite: () => void;
  myRole: Role | null;
  tokens: TokenRow[];
  tokensLoading: boolean;
  tokensError: boolean;
  loadTokens: () => void;
  changeTokenRole: (id: string, role: Role) => void;
  revokeToken: (row: TokenRow) => void;

  trashOpen: boolean;
  setTrashOpen: Dispatch<SetStateAction<boolean>>;
  trashBusy: boolean;
  trashRows: TrashRow[];
  restoreTrashed: (id: string) => void;
  purgeTrashed: (id: string) => void;

  historyOpen: boolean;
  setHistoryOpen: Dispatch<SetStateAction<boolean>>;
  historyBusy: boolean;
  historyRows: HistoryRow[];
  historyCurrent: number | null;
  historyPick: string | null;
  setHistoryPick: Dispatch<SetStateAction<string | null>>;
  historyDiff: boolean;
  setHistoryDiff: Dispatch<SetStateAction<boolean>>;
  historyPreview: HistoryRow | null;
  restoreVersion: () => void;
  detail: MemoDetail | null;
  handleWikiClick: (title: string) => void;

  importOpen: boolean;
  setImportOpen: Dispatch<SetStateAction<boolean>>;
  handleImportFiles: (files: FileList | File[] | null) => Promise<boolean> | void;

  toast: string;
  toastRef: RefObject<HTMLDivElement>;
  toastAction: { label: string; run: () => void } | null;
  dismissToast: () => void;

}

export function Modals({
  t,
  locale,
  roleOf,
  lightbox,
  setLightbox,
  deleteOpen,
  setDeleteOpen,
  handleDelete,
  wikiPreview,
  setWikiPreview,
  shareOpen,
  setShareOpen,
  shareBusy,
  shareInfo,
  shareState,
  retryShare,
  shareUrl,
  setShareEnabled,
  copyText,
  shareCopied,
  setShareCopied,
  sharePanelRef,
  pwOpen,
  setPwOpen,
  pwCurrent,
  setPwCurrent,
  pwNext,
  setPwNext,
  pwConfirm,
  setPwConfirm,
  pwMsg,
  pwBusy,
  changePassword,
  pwPanelRef,
  inviteOpen,
  setInviteOpen,
  demoMode,
  inviteName,
  setInviteName,
  inviteRole,
  setInviteRole,
  inviteExpiry,
  setInviteExpiry,
  inviteBusy,
  createInvite,
  inviteMsg,
  setInviteMsg,
  inviteOutput,
  setInviteOutput,
  setInviteShare,
  inviteKind,
  setInviteKind,
  inviteShare,
  shareInvite,
  myRole,
  tokens,
  tokensLoading,
  tokensError,
  loadTokens,
  changeTokenRole,
  revokeToken,
  trashOpen,
  setTrashOpen,
  trashBusy,
  trashRows,
  restoreTrashed,
  purgeTrashed,
  historyOpen,
  setHistoryOpen,
  historyBusy,
  historyRows,
  historyCurrent,
  historyPick,
  setHistoryPick,
  historyDiff,
  setHistoryDiff,
  historyPreview,
  restoreVersion,
  detail,
  handleWikiClick,
  importOpen,
  setImportOpen,
  handleImportFiles,
  toast,
  toastRef,
  toastAction,
  dismissToast,
}: ModalsProps) {
  const roleLabelOf = (role: Role) => roleOf(role);
  // The import dialog keeps what was picked until the person presses the button — a browser file
  // picker that posted on `change` gave no chance to see (or drop) what was about to be imported.
  const [importFiles, setImportFiles] = useState<File[]>([]);
  // A clipboard call that the browser refused must not read as "copied!".
  const [shareCopyFailed, setShareCopyFailed] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importDropHot, setImportDropHot] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (importOpen) return;
    setImportFiles([]);
    setImportBusy(false);
    setImportDropHot(false);
  }, [importOpen]);

  const numberFormat = new Intl.NumberFormat(locale);
  const formatTransfer = (bytes: number): string => {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${numberFormat.format(value)} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  };
  return (
    <>
      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.alt || t("lightbox.title")}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-4"
          data-fade
          onClick={() => setLightbox(null)}
        >
          <button
            type="button"
            aria-label={t("lightbox.close")}
            onClick={() => setLightbox(null)}
            className="absolute right-3 top-3 flex size-10 items-center justify-center rounded-full text-white/90 hover:bg-white/10"
          >
            <X className="size-5" />
          </button>
          <img
            src={lightbox.src}
            alt={lightbox.alt}
            className="max-h-[92vh] max-w-[94vw] rounded-lg object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
          {lightbox.alt && (
            <span className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs text-white/90">
              {lightbox.alt}
            </span>
          )}
        </div>
      )}

      {/* Delete Confirm Dialog */}
      {deleteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          data-fade
          // The backdrop closes it, like every other dialog here: the only way out used to be the
          // two buttons, and a press beside them did nothing at all.
          onClick={() => setDeleteOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sn2-delete-title"
            className="relative w-full max-w-xs rounded-2xl border p-5 shadow-xl"
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label={t("common.cancel")}
              onClick={() => setDeleteOpen(false)}
              className="absolute right-2 top-2 grid size-8 place-items-center rounded-full hover:bg-[var(--surface-2)]"
              style={{ color: "var(--muted)" }}
            >
              <X className="size-4" />
            </button>
            <p id="sn2-delete-title" className="mb-4 pr-6 text-sm font-medium">{t("note.deleteConfirm")}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteOpen(false);
                }}
                className="h-11 rounded-lg px-3 text-xs"
                style={{ backgroundColor: "var(--surface-2)" }}
              >
                {t("note.cancel")}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDelete();
                }}
                className="h-11 rounded-lg bg-red-600 px-3 text-xs font-semibold text-white"
              >
                {t("note.delete")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Wikilink L0 Preview */}
      {wikiPreview && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          data-fade
          onClick={() => setWikiPreview(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border p-4 shadow-xl"
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <div className="truncate text-sm font-bold">[[{wikiPreview.title}]]</div>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setWikiPreview(null)}
                className="stitch-btn h-9 w-9 shrink-0 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
              {wikiPreview.summary}
            </p>
          </div>
        </div>
      )}

      {/* Share dialog — the note stays private until someone turns the link on here. */}
      {shareOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("share.title")}
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
          data-fade
          onClick={() => setShareOpen(false)}
        >
          <div
            ref={sharePanelRef}
            className="my-auto w-full max-w-sm rounded-2xl border p-5 shadow-xl"
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-bold">
                <Share2 className="size-4" /> {t("share.title")}
              </h3>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setShareOpen(false)}
                className="stitch-btn h-9 w-9 shrink-0 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mb-3 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
              {t("share.hint")}
            </p>
            {shareState === "loading" ? (
              <p className="text-xs" style={{ color: "var(--muted)" }}>{t("common.loadingMore")}</p>
            ) : shareState === "error" ? (
              <div className="flex flex-col items-start gap-2 rounded-xl border px-3 py-3" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }} role="alert">
                <p className="m-0 text-xs" style={{ color: "var(--error-text)" }}>{t("share.error")}</p>
                <button
                  type="button"
                  onClick={() => retryShare()}
                  className="stitch-btn h-9 px-3 text-xs"
                  style={{ backgroundColor: "var(--bg)", color: "var(--text)" }}
                >
                  {t("common.retry")}
                </button>
              </div>
            ) : (
              <>
                <div
                  className="mb-3 grid grid-cols-2 gap-1 rounded-xl border p-1"
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
                  role="group"
                  aria-label={t("share.scope")}
                >
                  <button
                    type="button"
                    aria-pressed={!shareInfo?.shared}
                    disabled={shareBusy}
                    onClick={() => void setShareEnabled(false)}
                    className={`flex h-10 items-center justify-center gap-1 rounded-lg px-1 text-[12px] font-medium leading-tight disabled:opacity-50 ${
                      !shareInfo?.shared ? "stitch-accent-soft" : "hover:bg-white/5"
                    }`}
                  >
                    <Lock className="size-3.5 shrink-0" /> {t("share.off")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={Boolean(shareInfo?.shared)}
                    disabled={shareBusy}
                    onClick={() => void setShareEnabled(true)}
                    className={`flex h-10 items-center justify-center gap-1 rounded-lg px-1 text-[12px] font-medium leading-tight disabled:opacity-50 ${
                      shareInfo?.shared ? "stitch-accent-soft" : "hover:bg-white/5"
                    }`}
                  >
                    <Globe className="size-3.5 shrink-0" /> {t("share.on")}
                  </button>
                </div>

                {shareInfo?.shared && shareUrl ? (
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold" style={{ color: "var(--muted)" }}>
                      {t("share.linkLabel")}
                    </label>
                    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
                      <input
                        readOnly
                        value={shareUrl}
                        aria-label={t("share.linkLabel")}
                        onFocus={(e) => e.currentTarget.select()}
                        className="h-9 min-w-0 flex-1 rounded-lg border px-2 text-[12px] outline-none"
                        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)", color: "var(--text)" }}
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyText(shareUrl);
                          setShareCopied(ok);
                          setShareCopyFailed(!ok);
                          if (ok) window.setTimeout(() => setShareCopied(false), 1500);
                        }}
                        className="stitch-btn h-9 shrink-0 px-3 text-xs text-white"
                        style={{ backgroundColor: "var(--accent)" }}
                      >
                        {shareCopied ? t("note.copied") : t("share.copy")}
                      </button>
                    </div>
                    {shareCopyFailed && (
                      <p role="alert" className="mt-1 text-[12px]" style={{ color: "var(--error-text)" }}>
                        {t("note.copyFailed")}
                      </p>
                    )}
                    <p className="mt-2 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
                      {t("share.publicNote")}
                    </p>
                  </div>
                ) : (
                  <p className="text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
                    {t("share.offHint")}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Change password — the only credential a person manages here. Agent tokens live in the
          admin panel and never show up in this menu. */}
      {pwOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("pw.title")}
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
          data-fade
          onClick={() => setPwOpen(false)}
        >
        <div className="my-auto w-full max-w-sm rounded-2xl border p-5 shadow-xl"
            ref={pwPanelRef}
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{t("pw.title")}</h3>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setPwOpen(false)}
                className="stitch-btn h-9 w-9 shrink-0 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            {([
              ["pw.current", pwCurrent, setPwCurrent, "current-password"],
              ["pw.new", pwNext, setPwNext, "new-password"],
              ["pw.confirm", pwConfirm, setPwConfirm, "new-password"],
            ] as const).map(([label, value, setter, autocomplete]) => (
              <div key={label} className="mb-2.5">
                <label className="mb-1 block text-[12px] font-semibold" style={{ color: "var(--muted)" }}>
                  {t(label)}
                </label>
                <input
                  type="password"
                  value={value}
                  autoComplete={autocomplete}
                  onChange={(e) => setter(e.target.value)}
                  className="h-9 w-full rounded-lg border px-2.5 text-sm outline-none"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)", color: "var(--fg)" }}
                />
              </div>
            ))}
            {pwMsg && (
              <p
                role="alert"
                className="mt-1 text-[12px] leading-relaxed"
                style={{ color: pwMsg.kind === "ok" ? "var(--success-text)" : "var(--error-text)" }}
              >
                {pwMsg.text}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPwOpen(false)}
                className="stitch-btn h-9 px-3 text-xs"
                style={{ backgroundColor: "var(--surface-2)" }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={() => void changePassword()}
                disabled={pwBusy}
                className="stitch-btn h-9 px-3 text-xs font-semibold"
                style={{ backgroundColor: "var(--accent)", color: "#fff", opacity: pwBusy ? 0.7 : 1 }}
              >
                {pwBusy ? t("pw.busy") : t("pw.submit")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invite / Access Modal */}
      {inviteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
          data-fade
          onClick={() => setInviteOpen(false)}
        >
          <div
            className="my-auto w-full max-w-md rounded-2xl border p-5 shadow-xl"
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{t("invite.title")}</h3>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setInviteOpen(false)}
                className="stitch-btn h-9 w-9 shrink-0 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mb-3 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
              {t("invite.secureNote")}
            </p>

            {demoMode ? (
              <div className="flex flex-col gap-3">
                <p className="text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
                  {t("invite.demoDisabled")}
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyText(`${window.location.origin}/`);
                    setInviteMsg({
                      kind: ok ? "ok" : "err",
                      text: ok ? t("invite.humanLinkCopied") : t("error.actionFailed"),
                    });
                  }}
                  className="stitch-btn h-10 w-full justify-center gap-2 text-xs font-medium"
                  style={{ backgroundColor: "var(--surface-2)" }}
                >
                  <Copy className="size-4" /> {t("invite.copyDemoLink")}
                </button>
              </div>
            ) : (
              <>
                <div
                  role="group"
                  aria-label={t("invite.kindLabel")}
                  className="mb-3 grid grid-cols-2 gap-1 rounded-xl border p-1"
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
                >
                  {([
                    ["human", "👤", t("invite.kindHuman")],
                    ["agent", "🤖", t("invite.kindAgent")],
                  ] as const).map(([kind, icon, label]) => (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={inviteKind === kind}
                      onClick={() => {
                        setInviteKind(kind);
                        setInviteMsg(null);
                        setInviteOutput("");
                        setInviteShare(null);
                      }}
                      className={`stitch-btn h-11 justify-center gap-1 px-1 text-[12px] ${
                        inviteKind === kind ? "stitch-accent-soft" : ""
                      }`}
                    >
                      <span aria-hidden="true">{icon}</span> {label}
                    </button>
                  ))}
                </div>
                {inviteKind === "human" && (
                  <p className="mb-2 text-[12px]" style={{ color: "var(--muted)" }}>{t("invite.humanHint")}</p>
                )}
                <label className="mb-1 block text-xs font-semibold" style={{ color: "var(--muted)" }}>
                  {t("invite.nameLabel")}
                </label>
                <input
                  value={inviteName}
                  maxLength={64}
                  onChange={(e) => setInviteName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void createInvite();
                  }}
                  placeholder={t("invite.nameLabel")}
                  className="h-9 w-full rounded-lg border px-2.5 text-xs outline-none"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                />
                <label className="mb-1 mt-3 block text-xs font-semibold" style={{ color: "var(--muted)" }}>
                  {t("invite.roleLabel")}
                </label>
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as Role)}
                  aria-label={t("invite.roleLabel")}
                  className="h-9 w-full rounded-lg border px-2 text-xs outline-none"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                >
                  <option value="read">{roleLabelOf("read")}</option>
                  <option value="write">{roleLabelOf("write")}</option>
                  <option value="admin">{roleLabelOf("admin")}</option>
                </select>
                <label className="mb-1 mt-3 block text-xs font-semibold" style={{ color: "var(--muted)" }}>
                  {t("invite.expiryLabel")}
                </label>
                <select
                  value={inviteExpiry}
                  onChange={(e) => setInviteExpiry(Number(e.target.value))}
                  aria-label={t("invite.expiryLabel")}
                  className="h-9 w-full rounded-lg border px-2 text-xs outline-none"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                >
                  <option value={0}>{t("invite.expiryNever")}</option>
                  <option value={30}>{t("invite.expiry30")}</option>
                  <option value={90}>{t("invite.expiry90")}</option>
                  <option value={365}>{t("invite.expiry365")}</option>
                </select>
                <p className="mt-1 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
                  {t("invite.expiryHint")}
                </p>
                <button
                  type="button"
                  disabled={inviteBusy}
                  onClick={() => void createInvite()}
                  className="stitch-btn mt-3 h-10 w-full justify-center gap-2 text-xs font-semibold text-white disabled:opacity-50"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  <UserPlus className="size-4" /> {t("invite.create")}
                </button>
              </>
            )}

            {inviteMsg && (
              <p
                role="status"
                className="mt-3 text-xs leading-relaxed"
                style={{ color: inviteMsg.kind === "ok" ? "var(--success-text)" : "var(--error-text)" }}
              >
                {inviteMsg.text}
              </p>
            )}

            {inviteOutput && (
              <div className="mt-2">
                <textarea
                  readOnly
                  rows={inviteKind === "agent" ? 7 : 2}
                  value={inviteOutput}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label={t("invite.create")}
                  className="w-full resize-none rounded-lg border p-2 font-mono text-[12px] leading-relaxed"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                />
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyText(inviteOutput);
                      if (ok) {
                        setInviteMsg({
                          kind: "ok",
                          text: inviteKind === "agent" ? t("invite.agentPromptCopied") : t("invite.humanLinkCopied"),
                        });
                      }
                    }}
                    className="stitch-btn h-8 gap-1.5 px-2.5 text-xs"
                    style={{ backgroundColor: "var(--surface-2)" }}
                  >
                    <Copy className="size-3.5" /> {t("invite.copyAgain")}
                  </button>
                  {inviteShare && typeof navigator !== "undefined" && "share" in navigator && (
                    <button
                      type="button"
                      onClick={() => void shareInvite()}
                      className="stitch-btn h-8 gap-1.5 px-2.5 text-xs"
                      style={{ backgroundColor: "var(--surface-2)" }}
                    >
                      <Share2 className="size-3.5" /> {t("invite.share")}
                    </button>
                  )}
                </div>
              </div>
            )}

            {myRole === "admin" && (
              <div className="mt-4 border-t pt-3" style={{ borderColor: "var(--border)" }}>
                <div className="mb-2 text-xs font-bold" style={{ color: "var(--muted)" }}>
                  {t("invite.manage")}
                </div>
                {tokensLoading && tokens.length === 0 && (
                  <span className="text-xs" style={{ color: "var(--muted)" }}>
                    {t("common.loadingMore")}
                  </span>
                )}
                {tokensError && (
                  <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--muted)" }}>
                    <span>{t("error.loadFailed")}</span>
                    <button
                      type="button"
                      onClick={() => void loadTokens()}
                      className="stitch-btn h-7 px-2.5 text-[12px]"
                      style={{ backgroundColor: "var(--bg)" }}
                    >
                      {t("common.retry")}
                    </button>
                  </div>
                )}
                {!tokensLoading && !tokensError && tokens.length === 0 && (
                  <span className="text-xs" style={{ color: "var(--muted)" }}>
                    {t("invite.noTokens")}
                  </span>
                )}
                <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
                  {tokens.map((tk) => (
                    <div
                      key={tk.id}
                      className="flex items-center gap-1.5 rounded-lg border p-1.5"
                      style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
                    >
                      <span className="flex min-w-0 flex-1 flex-col leading-tight">
                        <span className="truncate text-xs">{/^(human|user|owner)[-_:. ]/i.test(tk.agent_id) ? "👤" : "🤖"} {tk.agent_id}</span>
                        <span className="truncate text-[12px]" style={{ color: tk.expired ? "var(--error-text)" : "var(--muted)" }}>
                          {tk.expires_at
                            ? `${tk.expired ? t("invite.expired") : t("invite.expiresAt")} ${new Date(tk.expires_at).toLocaleDateString(
                                locale === "ko" ? "ko-KR" : locale === "ja" ? "ja-JP" : locale === "zh" ? "zh-CN" : locale === "es" ? "es-ES" : "en-US",
                                { year: "numeric", month: "short", day: "numeric" },
                              )}`
                            : t("invite.expiryNever")}
                        </span>
                      </span>
                      <select
                        value={tk.role}
                        onChange={(e) => void changeTokenRole(tk.id, e.target.value as Role)}
                        aria-label={`${tk.agent_id} · ${t("invite.roleLabel")}`}
                        className="h-7 shrink-0 rounded-md border px-1 text-[12px] outline-none"
                        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                      >
                        <option value="read">{roleLabelOf("read")}</option>
                        <option value="write">{roleLabelOf("write")}</option>
                        <option value="admin">{roleLabelOf("admin")}</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void revokeToken(tk)}
                        aria-label={`${t("invite.revoke")} ${tk.agent_id}`}
                        title={t("invite.revoke")}
                        className="stitch-btn h-7 w-7 shrink-0 justify-center p-0 text-[var(--error-text)]"
                        style={{ backgroundColor: "var(--bg)" }}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Trash Modal */}
      {trashOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
          data-fade
          onClick={() => setTrashOpen(false)}
        >
          <div
            className="my-auto w-full max-w-md rounded-2xl border p-5 shadow-xl"
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{t("trash.title")}</h3>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setTrashOpen(false)}
                className="stitch-btn h-9 w-9 shrink-0 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            {trashBusy && trashRows.length === 0 && (
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                {t("common.loadingMore")}
              </span>
            )}
            {!trashBusy && trashRows.length === 0 && (
              <p className="py-4 text-center text-xs" style={{ color: "var(--muted)" }}>
                {t("trash.empty")}
              </p>
            )}
            <div className="flex max-h-[60vh] flex-col gap-1.5 overflow-y-auto">
              {trashRows.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-col gap-1.5 rounded-xl border p-2.5"
                  style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
                >
                  <span className="truncate text-[13px] font-semibold">{row.title}</span>
                  <span className="truncate text-[12px]" style={{ color: "var(--muted)" }}>
                    🤖 {row.last_actor} · {formatStamp(row.updated_at, locale)}
                  </span>                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={trashBusy}
                      onClick={() => void restoreTrashed(row.id)}
                      className="stitch-btn h-8 gap-1.5 px-2.5 text-xs disabled:opacity-45"
                      style={{ backgroundColor: "var(--bg)" }}
                    >
                      <RotateCcw className="size-3.5" /> {t("trash.restore")}
                    </button>
                    {myRole === "admin" && (
                      <button
                        type="button"
                        disabled={trashBusy}
                        onClick={() => void purgeTrashed(row.id)}
                        title={t("trash.purgeConfirm")}
                        className="stitch-btn h-8 gap-1.5 px-2.5 text-xs text-[var(--error-text)] disabled:opacity-45"
                        style={{ backgroundColor: "var(--bg)" }}
                      >
                        <Trash2 className="size-3.5" /> {t("trash.purge")}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {myRole !== "admin" && trashRows.length > 0 && (
              <p className="mt-2 text-[12px]" style={{ color: "var(--muted)" }}>
                {t("trash.adminOnly")}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Version History Modal */}
      {historyOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
          data-fade
          onClick={() => setHistoryOpen(false)}
        >
          <div
            className="my-auto w-full max-w-2xl rounded-2xl border p-5 shadow-xl"
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">
                {t("history.title")}
                {historyCurrent !== null && (
                  <span className="ml-2 text-xs font-normal" style={{ color: "var(--muted)" }}>
                    {t("history.current")} v{historyCurrent}
                  </span>
                )}
              </h3>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setHistoryOpen(false)}
                className="stitch-btn h-9 w-9 shrink-0 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            {historyBusy && historyRows.length === 0 && (
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                {t("common.loadingMore")}
              </span>
            )}
            {!historyBusy && historyRows.length === 0 && (
              <p className="py-6 text-center text-xs" style={{ color: "var(--muted)" }}>
                {t("history.empty")}
              </p>
            )}
            <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
              {historyRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  aria-pressed={historyPick === row.id}
                  onClick={() => setHistoryPick(row.id)}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs ${
                    historyPick === row.id ? "stitch-accent-soft" : "hover:opacity-80"
                  }`}
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
                >
                  <span className="stitch-tabular shrink-0 font-semibold">v{row.version}</span>
                  <span className="min-w-0 flex-1 truncate" style={{ color: "var(--muted)" }}>
                    {row.reason} · {actorKind(row.actor, row.actor_kind) === "agent" ? "🤖" : "👤"} {row.actor}
                  </span>
                  <time className="shrink-0 text-[12px]" style={{ color: "var(--muted)" }} dateTime={row.created_at}>
                    {formatStamp(row.created_at, locale)}
                  </time>
                </button>
              ))}
            </div>
            {historyPreview && (
              <div className="mt-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                    {t("history.preview")} · v{historyPreview.version} → v{historyCurrent ?? "?"}
                  </span>
                  {historyPreview.content != null && (
                    <button
                      type="button"
                      aria-pressed={historyDiff}
                      onClick={() => setHistoryDiff((v) => !v)}
                      className={`stitch-btn h-7 px-2 text-[12px] ${historyDiff ? "stitch-accent-soft" : ""}`}
                      style={{ backgroundColor: historyDiff ? undefined : "var(--surface-2)" }}
                    >
                      {t("history.diff")}
                    </button>
                  )}
                </div>
                <div
                  className="max-h-64 overflow-y-auto rounded-xl border p-3"
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
                >
                  {historyPreview.content == null ? (
                    <p className="text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
                      {t("history.redacted")}
                    </p>
                  ) : historyDiff ? (
                    <div className="font-mono text-[12px] leading-relaxed">
                      {lineDiff(historyPreview.content, detail?.content_md ?? "").map((row, idx) => (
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
                            color:
                              row.type === "add" ? "var(--success-text)" : row.type === "del" ? "var(--error-text)" : "var(--muted)",
                          }}
                        >
                          {`${row.type === "add" ? "+ " : row.type === "del" ? "- " : "  "}${row.text}`}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <MarkdownView
                      content={historyPreview.content}
                      onWikiClick={handleWikiClick}
                      onImageClick={(src, alt) => setLightbox({ src, alt })}
                      externalImageLabel={t("image.loadExternal")}
                    />
                  )}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                  {demoMode && (
                    <p className="m-0 mr-auto text-[12px]" style={{ color: "var(--muted)" }}>
                      {t("note.editDemoNote")}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={historyBusy || demoMode || historyPreview.content == null || historyPreview.version === historyCurrent}
                    onClick={() => void restoreVersion()}
                    className="stitch-btn h-9 gap-1.5 px-3 text-xs font-semibold text-white disabled:opacity-45"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    <RotateCcw className="size-3.5" /> {t("history.restore")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Import Modal */}
      {importOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          data-fade
          onClick={() => setImportOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border p-5 shadow-xl"
            data-pop
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{t("import.title")}</h3>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setImportOpen(false)}
                className="stitch-btn h-9 w-9 shrink-0 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mb-2 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
              {t("import.hint")}
            </p>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setImportDropHot(true);
              }}
              onDragLeave={() => setImportDropHot(false)}
              onDrop={(e) => {
                e.preventDefault();
                setImportDropHot(false);
                const dropped = Array.from(e.dataTransfer.files ?? []);
                if (dropped.length > 0) setImportFiles(dropped);
              }}
              className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-4 text-center"
              style={{
                borderColor: importDropHot ? "var(--accent)" : "var(--border)",
                backgroundColor: "var(--surface-2)",
              }}
            >
              <input
                ref={importInputRef}
                type="file"
                multiple
                accept=".md,.txt"
                className="sr-only"
                onChange={(e) => {
                  setImportFiles(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="stitch-btn h-9 px-3 text-xs font-medium"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                {t("import.pick")}
              </button>
              <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                {importFiles.length > 0 ? t("import.chosen").replace("{n}", String(importFiles.length)) : t("import.none")}
              </span>
            </div>
            {importFiles.length > 0 && (
              <ul className="mt-2 flex max-h-28 flex-col gap-1 overflow-y-auto text-[12px]">
                {importFiles.slice(0, 20).map((file) => (
                  <li key={`${file.name}-${file.size}`} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">{file.name}</span>
                    <span className="shrink-0 stitch-tabular" style={{ color: "var(--muted)" }}>
                      {formatTransfer(file.size)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="stitch-btn h-9 px-3 text-xs"
                style={{ backgroundColor: "var(--surface-2)" }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={importBusy || importFiles.length === 0}
                onClick={async () => {
                  setImportBusy(true);
                  try {
                    await handleImportFiles(importFiles);
                  } finally {
                    setImportBusy(false);
                  }
                }}
                className="stitch-btn h-9 px-3 text-xs font-semibold text-white disabled:opacity-45"
                style={{ backgroundColor: "var(--accent)" }}
              >
                {importBusy ? t("import.running") : t("import.run")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="sn2-safe-bottom pointer-events-none fixed bottom-4 left-1/2 z-[60] w-max max-w-[92vw] -translate-x-1/2">
          <div
            ref={toastRef}
            role="status"
            // The wrapper is `pointer-events-none` so the toast never blocks the page; without
            // this the "실행 취소" press fell through to the memo card behind it.
            className="pointer-events-auto flex w-max max-w-[92vw] items-center rounded-full border px-4 py-2 text-xs shadow-lg"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            <span className="align-middle">{toast}</span>
            {toastAction && (
              <button
                type="button"
                onClick={() => {
                  const run = toastAction.run;
                  dismissToast();
                  run();
                }}
                className="ml-2 align-middle rounded-full px-2.5 py-1 text-xs font-semibold"
                style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" }}
              >
                {toastAction.label}
              </button>
            )}
          </div>
        </div>
      )}

    </>
  );
}
