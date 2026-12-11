/**
 * RT-1316 (shared by RT-1798, N5a): how a pairing code shown once leaves the screen. Copy writes the
 * system clipboard only after a click and reports whether the clipboard took it; print prints in
 * place (`window.print()`, no new window, frame or file) and ends when the browser says printing is
 * over, or after a fallback. Used by the classic `IssuedCodeActions` and the VNext issue sheet.
 */
import { useEffect, useState } from "react";

/** Whether the clipboard accepted the text: "copied" is said only then. */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** If the browser never says printing is over, the printout leaves after this. */
const PRINT_FALLBACK_MS = 60_000;

/**
 * `printing` is true while the printout is mounted. Some browsers return from print() before they
 * snapshot the page, so the call returning is not the signal; `afterprint` is, with a timer fallback.
 */
export function usePrintInPlace(): { printing: boolean; print: () => void } {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done, { once: true });
    const fallback = setTimeout(done, PRINT_FALLBACK_MS);
    window.print();
    return () => {
      window.removeEventListener("afterprint", done);
      clearTimeout(fallback);
    };
  }, [printing]);
  return { printing, print: () => setPrinting(true) };
}
