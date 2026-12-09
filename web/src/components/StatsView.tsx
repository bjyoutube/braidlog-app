/**
 * Per-agent byte telemetry as a screen, not a modal.
 *
 * It used to be a full-screen dialog: pressing "에이전트 토큰 통계" covered the workspace, and the
 * next click anywhere only dismissed the backdrop — the live PC report called that a freeze
 * (`먹통`). As a screen in the main column the sidebar stays live (`목록으로`, folders, tags,
 * search all work immediately), Esc goes back, and nothing locks the page behind an overlay.
 */

import { ArrowLeft, BarChart3, RefreshCw } from "lucide-react";
import type { createTranslator } from "../i18n";

export interface StatsRow {
  agent_id: string;
  calls: number;
  res_bytes: number;
}

export interface StatsViewProps {
  t: ReturnType<typeof createTranslator>;
  locale: string;
  rows: StatsRow[];
  error: "forbidden" | "error" | null;
  loading: boolean;
  onRefresh: () => void;
  onBack: () => void;
}

export function StatsView({ t, locale, rows, error, loading, onRefresh, onBack }: StatsViewProps) {
  const numberFormat = new Intl.NumberFormat(locale);
  const formatBytes = (bytes: number): string => {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${numberFormat.format(value)} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  };

  const totalCalls = rows.reduce((sum, row) => sum + (Number(row.calls) || 0), 0);
  const totalBytes = rows.reduce((sum, row) => sum + (Number(row.res_bytes) || 0), 0);

  return (
    <section className="flex w-full flex-col gap-3" aria-label={t("stats.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <BarChart3 className="size-[18px] shrink-0 opacity-70" aria-hidden="true" />
          <h2 className="truncate text-[15px] font-semibold">{t("stats.title")}</h2>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="stitch-btn h-9 gap-1.5 px-3 text-xs disabled:opacity-50"
            style={{ backgroundColor: "var(--surface-2)" }}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            {t("common.retry")}
          </button>
          <button
            type="button"
            onClick={onBack}
            className="stitch-btn h-9 gap-1.5 px-3 text-xs"
            style={{ backgroundColor: "var(--surface-2)" }}
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            {t("note.back")}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-3 overflow-hidden rounded-xl border" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
        {[
          { value: numberFormat.format(rows.length), label: t("stats.agents") },
          { value: numberFormat.format(totalCalls), label: t("stats.calls") },
          { value: formatBytes(totalBytes), label: t("stats.bytes") },
        ].map((stat, index) => (
          <div
            key={stat.label}
            className="flex flex-col items-center justify-center gap-0.5 px-2 py-2.5"
            style={index > 0 ? { borderLeft: "1px solid var(--border)" } : undefined}
          >
            <span className="stitch-tabular text-[17px] font-bold leading-none">{stat.value}</span>
            <span className="text-[11px]" style={{ color: "var(--muted)" }}>
              {stat.label}
            </span>
          </div>
        ))}
      </div>

      {error && (
        <div className="rounded-lg p-3 text-xs" role="alert" style={{ backgroundColor: "var(--surface-2)", color: "var(--error-text)" }}>
          {error === "forbidden" ? t("stats.forbidden") : t("error.loadFailed")}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
        <div
          className="grid grid-cols-[1fr_auto_auto] gap-2 border-b px-3 py-2 text-[11px] font-semibold uppercase tracking-wider"
          style={{ borderColor: "var(--border)", color: "var(--muted)" }}
        >
          <span>{t("stats.agents")}</span>
          <span className="text-right">{t("stats.calls")}</span>
          <span className="text-right">{t("stats.bytes")}</span>
        </div>
        {rows.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs" style={{ color: "var(--muted)" }}>
            {loading ? t("common.loadingMore") : t("stats.noRows")}
          </p>
        ) : (
          <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
            {rows.map((row) => (
              <li key={row.agent_id} className="grid grid-cols-[1fr_auto_auto] items-center gap-2 px-3 py-2 text-[12.5px]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span aria-hidden="true">🤖</span>
                  <span className="truncate">{row.agent_id}</span>
                </span>
                <span className="stitch-tabular text-right">{numberFormat.format(Number(row.calls) || 0)}</span>
                <span className="stitch-tabular text-right" style={{ color: "var(--muted)" }}>
                  {formatBytes(Number(row.res_bytes) || 0)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
