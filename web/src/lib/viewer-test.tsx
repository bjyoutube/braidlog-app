import { useEffect, useRef, useState } from "react";
import { DocViewerDialog } from "./doc-viewer";
import { formatBytes } from "./image-compress-core";

/**
 * `/viewer-test` — a small harness that opens a real local file with the same viewer component a
 * note attachment uses (C1). Handy on a phone: pick a .hwp/.hwpx/.xlsx/.docx/.pdf and see exactly
 * what a reader of a note gets, without uploading anything.
 */
export function ViewerTest({
  locale,
  labels,
}: {
  locale: string;
  labels: { title: string; hint: string; pick: string; open: string; loading: string; failed: string; download: string; close: string; retry: string };
}) {
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState<string>("");
  const [manualUrl, setManualUrl] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // A blob URL lives until it is revoked; free the previous one when the file changes/unmounts.
  useEffect(() => {
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    setOpen(true);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4" data-testid="viewer-test">
      <div>
        <h2 className="flex items-center gap-1.5 text-[15px] font-semibold">
          <span aria-hidden="true">📄</span> {labels.title}
        </h2>
        <p className="mt-1 text-[12px]" style={{ color: "var(--muted)" }}>
          {labels.hint}
        </p>
      </div>

      <div
        className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed p-8 text-center"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const dropped = event.dataTransfer.files?.[0];
          if (dropped) setFile(dropped);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.docx,.doc,.xlsx,.xls,.pptx,.hwp,.hwpx,.ofd,.csv,.txt,.md,.json"
          className="hidden"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="stitch-btn h-9 px-3 text-[12px]"
          style={{ backgroundColor: "var(--surface-2)" }}
        >
          {labels.pick}
        </button>
        {file && (
          <p className="text-[12px]" style={{ color: "var(--muted)" }}>
            {file.name} · {formatBytes(file.size)}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-[12px]" style={{ color: "var(--muted)" }}>
          URL
          <input
            value={manualUrl}
            onChange={(event) => setManualUrl(event.target.value)}
            placeholder="/api/v1/files/<key>.xlsx"
            className="h-9 w-full rounded-lg border px-2 text-[12px]"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)", color: "var(--text)" }}
          />
        </label>
        <button
          type="button"
          disabled={!manualUrl.trim()}
          onClick={() => {
            setUrl(manualUrl.trim());
            setOpen(true);
          }}
          className="stitch-btn h-9 px-3 text-[12px] disabled:opacity-50"
          style={{ backgroundColor: "var(--surface-2)" }}
        >
          {labels.open}
        </button>
      </div>

      {open && url && (
        <DocViewerDialog
          open={open}
          url={url}
          name={file?.name ?? manualUrl.split("/").pop() ?? "document"}
          locale={locale}
          labels={{
            loading: labels.loading,
            failed: labels.failed,
            download: labels.download,
            retry: labels.retry,
            close: labels.close,
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export default ViewerTest;
