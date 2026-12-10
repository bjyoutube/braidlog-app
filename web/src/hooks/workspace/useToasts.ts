/**
 * The toast and its optional action ("실행 취소"). One timer owns both, so a second toast
 * cannot be cut short by the first one's timeout.
 *
 * The setters and the timer ref are returned as well: signing out clears the toast from
 * `useWorkspace` with the same three calls the hook makes internally.
 */
import { useRef, useState } from "react";

export function useToasts() {
  const [toast, setToast] = useState("");
  // A toast can carry one action ("실행 취소") for the few seconds it is on screen.
  const [toastAction, setToastAction] = useState<{ label: string; run: () => void } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const dismissToast = () => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast("");
    setToastAction(null);
  };

  const showToast = (message: string, action?: { label: string; run: () => void }) => {
    // A second toast used to be cleared by the *first* toast's timer, cutting the new one short.
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(message);
    setToastAction(action ?? null);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast("");
      setToastAction(null);
    }, action ? 6000 : 4000);
  };

  return { toast, toastAction, setToast, setToastAction, toastTimerRef, showToast, dismissToast };
}
