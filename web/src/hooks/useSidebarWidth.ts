/**
 * Desktop sidebar width, dragged and remembered.
 *
 * The sidebar is the reader's own column: a deep folder tree needs more room than a short one,
 * so its right edge is a drag handle (220–420 px) and the choice survives a reload. The value is
 * clamped on read as well as on write, because a stale or hand-edited `localStorage` entry must
 * never leave the workspace with a zero-width or screen-eating column.
 */

import { useCallback, useEffect, useState } from "react";

export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 256;
const STORAGE_KEY = "sn2.sidebarW";

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT;
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)));
}

function readStoredWidth(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return SIDEBAR_DEFAULT;
    return clampSidebarWidth(Number(raw));
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

export interface SidebarWidth {
  width: number;
  resizing: boolean;
  /** Pointer drag from the handle on the sidebar's right edge. */
  startResize: (event: React.PointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => void;
  /** Keyboard resize (← / →) for the separator itself. */
  nudge: (delta: number) => void;
  reset: () => void;
}

export function useSidebarWidth(): SidebarWidth {
  const [width, setWidth] = useState<number>(() =>
    typeof window === "undefined" ? SIDEBAR_DEFAULT : readStoredWidth(),
  );
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(width));
    } catch {
      // A full or blocked storage must not break resizing for this session.
    }
  }, [width]);

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = width;
      setResizing(true);
      const previousCursor = document.body.style.cursor;
      const previousSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const move = (ev: PointerEvent) => {
        setWidth(clampSidebarWidth(startWidth + (ev.clientX - startX)));
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
        document.body.style.cursor = previousCursor;
        document.body.style.userSelect = previousSelect;
        setResizing(false);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
    },
    [width],
  );

  const nudge = useCallback((delta: number) => {
    setWidth((current) => clampSidebarWidth(current + delta));
  }, []);

  const reset = useCallback(() => setWidth(SIDEBAR_DEFAULT), []);

  return { width, resizing, startResize, nudge, reset };
}
