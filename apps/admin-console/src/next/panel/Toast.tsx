import { useCallback, useEffect, useState } from "react";
import { Ic } from "../icons";
import { Overlay } from "../ui";

/**
 * RT-1741 a write's success note: a short polite status in the shell's toast place, gone after six
 * seconds. Successes only; a failure is a persistent line where the write was made.
 */
export interface ToastNote {
  text: string;
  /** Bumps on every note, so the same words twice restart the timer and are announced again. */
  seq: number;
}

export function SavedToast({
  note,
  onDone,
}: Readonly<{ note: ToastNote | null; onDone: () => void }>): React.JSX.Element {
  useEffect(() => {
    if (!note) return;
    const id = window.setTimeout(onDone, 6000);
    return () => window.clearTimeout(id);
  }, [note, onDone]);
  const text = note?.text ?? null;
  return (
    <Overlay>
      <output className="d-sr" aria-live="polite">
        {/* An alternating invisible mark makes a repeated note a new text to announce. */}
        {text ? `${text}${note && note.seq % 2 ? "\u200b" : ""}` : ""}
      </output>
      {text ? (
        <div className="d-toast d-prod-toast" aria-hidden="true">
          <Ic name="check" />
          <span>{text}</span>
        </div>
      ) : null}
    </Overlay>
  );
}

/** A page's toast: `note` shows a success note, `clear` ends it (SavedToast calls it). */
export function useToast(): {
  toast: ToastNote | null;
  note: (text: string) => void;
  clear: () => void;
} {
  const [toast, setToast] = useState<ToastNote | null>(null);
  const clear = useCallback(() => setToast(null), []);
  const note = (text: string) => setToast((x) => ({ text, seq: (x?.seq ?? 0) + 1 }));
  return { toast, note, clear };
}
