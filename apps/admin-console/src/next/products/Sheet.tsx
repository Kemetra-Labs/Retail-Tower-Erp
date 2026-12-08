import { type ReactNode, useId, useRef } from "react";
import { Ic } from "../icons";
import { Overlay, Scrim, useOverlayFocus } from "../ui";

/**
 * RT-1741 the product page's side sheet: the view-only store values drawer (S2) and the edit sheet
 * (S3a) share it. A positioned panel in the shell's overlay root with a title, the product's name
 * under it, a close button, a scrolling body and a footer. Focus moves in, Tab stays inside, Esc
 * and the backdrop ask `onClose` (which may refuse, for unsaved changes), and focus returns.
 */
export function Sheet({
  title,
  productName,
  closeLabel,
  initialFocus = "[data-drawer-close]",
  onClose,
  footer,
  children,
}: Readonly<{
  title: string;
  productName: string;
  closeLabel: string;
  initialFocus?: string;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}>): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const hid = useId();
  useOverlayFocus(ref, onClose, initialFocus);
  return (
    <Overlay>
      <Scrim onClose={onClose} />
      <div
        ref={ref}
        className="d-insp d-prod-drawer"
        // biome-ignore lint/a11y/useSemanticElements: a drawer is a positioned panel in the shell's overlay root, not a <dialog>; focus is trapped and restored by useOverlayFocus, as the shell's sheets.
        role="dialog"
        aria-modal="true"
        aria-labelledby={hid}
      >
        <div className="d-insp__h">
          <h2 id={hid}>
            {title}
            <span className="d-prod-drawer__sub">
              <bdi dir="auto">{productName}</bdi>
            </span>
          </h2>
          <span className="sp" />
          <button
            type="button"
            data-drawer-close=""
            className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <Ic name="x" size="sm" />
          </button>
        </div>
        <div className="d-insp__b">{children}</div>
        {footer ? <div className="d-insp__f d-prod-drawer__f">{footer}</div> : null}
      </div>
    </Overlay>
  );
}
