/**
 * The graph's picture picker — a small dropdown in the graph control bar.
 *
 * A native `<select>` was the other option, but its popup is drawn by the browser: it cannot be
 * styled to the app's surfaces, and it covers the very graph it is choosing a picture for. This is
 * a button with a listbox underneath, closed by Escape, by a press outside, and by the choice
 * itself. On a phone the trigger takes the whole row and the list opens under it, so neither the
 * list nor the "fit to screen" button beside it can run off a 390px screen.
 */

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Layers } from "lucide-react";

export type GraphThemeId = "text" | "neon" | "focus" | "flat";

export interface GraphThemeOption {
  id: GraphThemeId;
  label: string;
}

export function GraphThemeMenu({
  value,
  label,
  options,
  onChange,
  testId = "graph-theme-menu",
}: {
  value: GraphThemeId;
  label: string;
  options: ReadonlyArray<GraphThemeOption>;
  onChange: (id: GraphThemeId) => void;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = options.find((option) => option.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div ref={wrapRef} className="relative w-full min-w-0 sm:w-auto">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        data-testid={testId}
        onClick={() => setOpen((prev) => !prev)}
        className="stitch-btn h-9 w-full justify-between gap-1.5 px-2.5 text-[12px] hover:opacity-80 sm:w-auto"
        style={{ backgroundColor: "var(--surface-2)" }}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Layers className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{current?.label ?? ""}</span>
        </span>
        <ChevronDown className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <>
          {/* A press anywhere else closes the list; it sits under the list, over the page. */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            role="listbox"
            aria-label={label}
            data-testid={`${testId}-list`}
            className="stitch-card absolute left-0 right-0 top-full z-50 mt-1.5 min-w-full p-1.5 shadow-lg sm:left-auto sm:right-0 sm:w-60"
          >
            {options.map((option) => (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={option.id === value}
                data-testid={`${testId}-${option.id}`}
                onClick={() => {
                  onChange(option.id);
                  setOpen(false);
                }}
                className={`stitch-btn flex min-h-9 w-full items-center justify-between gap-1.5 px-2.5 py-1.5 text-left text-[12px] ${
                  option.id === value ? "stitch-accent-soft" : "hover:opacity-80"
                }`}
              >
                <span className="truncate">{option.label}</span>
                {option.id === value && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default GraphThemeMenu;
