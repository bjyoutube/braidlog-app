/**
 * Enter motion for surfaces that appear on demand.
 *
 * Timing follows the X-sourced spec (`@Leviwoyun` / `@define_app`): a slow, natural deceleration
 * on a phone (`cubic-bezier(0.32, 0.72, 0, 1)`) and the same move at roughly two thirds of the
 * duration on a desktop, so a cached 0ms open still reads as a transition instead of a flash.
 * Small surfaces (popovers, menus) use 150ms with a tighter curve; a reader who asked for reduced
 * motion gets a 150ms fade and no travel at all.
 *
 * Only `transform`/`opacity` is animated so the compositor keeps it at 60fps, and the end state is
 * committed before the animation is torn down so nothing snaps back (the flicker this replaces).
 */

/** The primary curve: an iOS-like deceleration that starts quick and settles slowly. */
export const EASE_PRIMARY = "cubic-bezier(0.32, 0.72, 0, 1)";
/** A light spring for surfaces that should feel physical. */
export const EASE_SPRING = "cubic-bezier(0.22, 1.10, 0.36, 1)";
/** Popups, dropdowns, toasts: 150ms and a curve that does not overshoot. */
export const EASE_POPOVER = "cubic-bezier(0.215, 0.61, 0.355, 1)";
export const DURATION_POPOVER = 150;
export const DURATION_REDUCED = 150;

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function isPhone(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(max-width: 767px)").matches);
}

/**
 * Duration of a full-pane move: 350–400ms on a phone, 240–270ms on a desktop (2/3).
 * A 390px screen gets the longer end; a wide window does not need the extra 100ms of travel.
 */
export function paneDuration(): number {
  if (isPhone()) return 380;
  return 255;
}

/**
 * One-shot enter motion, on `transform`/`opacity` only so the compositor keeps it at 60fps.
 *
 * The last frame matters more than the first: `fill: "both"` holds the end state while the
 * animation finishes, then `commitStyles()` writes that same state into the element's own style
 * before enabling it, so removing the animation cannot snap the element back (the flicker this
 * replaces). `cancel()` afterwards leaves nothing running and no stale inline transform.
 */
export function animateIn(
  el: Element | null,
  opts?: { from?: Keyframe; duration?: number; delay?: number; easing?: string },
): void {
  if (!el || prefersReducedMotion() || typeof (el as HTMLElement).animate !== "function") return;
  const node = el as HTMLElement;
  const anim = node.animate(
    [opts?.from ?? { transform: "translateY(8px) scale(0.99)", opacity: 0 }, { transform: "translateY(0) scale(1)", opacity: 1 }],
    {
      duration: opts?.duration ?? 240,
      delay: opts?.delay ?? 0,
      easing: opts?.easing ?? EASE_SPRING,
      fill: "both",
    },
  );
  anim.finished
    .then(() => {
      try {
        anim.commitStyles();
      } catch {
        // commitStyles can refuse on a detached node; the end state is still the rendered one.
      }
      anim.cancel();
    })
    .catch(() => {
      /* a cancelled animation is not an error */
    });
}

/**
 * The note pane rises into place: one move on the phone (380ms) and a shorter one on desktop.
 * The body text fades in after half the travel, so it does not ghost through the previous note
 * while the pane is still moving.
 */
export function animateDetailIn(el: Element | null, content?: Element | null): void {
  const duration = paneDuration();
  animateIn(el, {
    from: isPhone() ? { opacity: 0, transform: "translateY(14px) scale(0.985)" } : { opacity: 0, transform: "translateY(8px) scale(0.995)" },
    duration,
    easing: EASE_PRIMARY,
  });
  if (content) {
    animateIn(content, {
      from: { opacity: 0, transform: "translateY(4px)" },
      duration: Math.round(duration * 0.55),
      delay: Math.round(duration * 0.45),
      easing: EASE_PRIMARY,
    });
  }
}

/** Popover/dropdown entrance: 150ms, no travel beyond a few pixels, and it never overshoots. */
export function animatePopover(el: Element | null): void {
  animateIn(el, {
    from: { opacity: 0, transform: "translateY(-4px) scale(0.985)" },
    duration: DURATION_POPOVER,
    easing: EASE_POPOVER,
  });
}

/** Backdrop fade — opacity alone, so a full-screen layer never triggers layout work. */
export function animateFade(el: Element | null, duration = 200): void {
  if (!el) return;
  // Reduced motion still gets a short fade: an instant appearance reads as a glitch.
  const length = prefersReducedMotion() ? DURATION_REDUCED : duration;
  if (typeof (el as HTMLElement).animate !== "function") return;
  const anim = (el as HTMLElement).animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: length,
    easing: prefersReducedMotion() ? "linear" : EASE_POPOVER,
    fill: "both",
  });
  anim.finished
    .then(() => {
      try {
        anim.commitStyles();
      } catch {
        // Detached node: the rendered state already is the end frame.
      }
      anim.cancel();
    })
    .catch(() => {
      /* a cancelled animation is not an error */
    });
}
