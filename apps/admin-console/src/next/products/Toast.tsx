import { useEffect } from "react";
import { Ic } from "../icons";
import { Overlay } from "../ui";

/**
 * RT-1741 a write's success note: a short polite status in the shell's toast place, gone after six
 * seconds. Successes only; a failure is a persistent line where the write was made.
 */
export function SavedToast({
  text,
  onDone,
}: Readonly<{ text: string | null; onDone: () => void }>): React.JSX.Element {
  useEffect(() => {
    if (!text) return;
    const id = window.setTimeout(onDone, 6000);
    return () => window.clearTimeout(id);
  }, [text, onDone]);
  return (
    <Overlay>
      <output className="d-sr" aria-live="polite">
        {text ?? ""}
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
