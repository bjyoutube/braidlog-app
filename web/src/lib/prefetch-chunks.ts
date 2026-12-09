let warmed = false;

function warm(): void {
  if (warmed) return;
  warmed = true;
  void import("../components/NoteDetail").catch(() => {});
  void import("../components/Modals").catch(() => {});
  void import("./graph-view").catch(() => {});
  void import("../components/LoginPanel").catch(() => {});
}

// Warm secondary screen chunks once the browser hits idle time (with a short fallback timer).
export function warmAppChunks(): void {
  if (typeof window === "undefined") return;
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(
      () => {
        warm();
      },
      { timeout: 2000 },
    );
    return;
  }
  window.setTimeout(warm, 1200);
}

const INTERACTION_EVENTS = ["pointerdown", "touchstart", "keydown"] as const;

// Warm on the first user interaction in case idle time has not fired yet.
export function warmOnFirstInteraction(): () => void {
  if (typeof window === "undefined") return () => {};

  const cleanup = () => {
    for (const event of INTERACTION_EVENTS) {
      window.removeEventListener(event, onInteract);
    }
  };

  const onInteract = () => {
    cleanup();
    warm();
  };

  for (const event of INTERACTION_EVENTS) {
    window.addEventListener(event, onInteract, { once: true, passive: true });
  }

  return cleanup;
}
