import { type ReactNode, useEffect, useRef } from "react";
import { Ic } from "../icons";
import { isSheet, useSheetContainment } from "../today/RecordPanel";
import { Scrim, trapTab } from "../ui";

/**
 * RT-1735 / RT-1742 the frame of a contextual inspector in the Products workspace (RT-1734 D1,
 * arrangement A), shared by the Catalog and Unmatched barcodes views. From 1280px it sits beside the
 * list; below that it is a slide-over that keeps focus inside and closes on Esc. Opening moves focus
 * into it; closing returns focus to the row link that opened it (`a[data-prod-row="<rowId>"]`).
 */
/** The quiet x of a panel's head (inspector, sheet). */
export function CloseButton({
  label,
  onClose,
  ...rest
}: Readonly<{ label: string; onClose: () => void } & Record<`data-${string}`, string>>) {
  return (
    <button
      type="button"
      className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
      aria-label={label}
      onClick={onClose}
      {...rest}
    >
      <Ic name="x" size="sm" />
    </button>
  );
}

const INSPECTOR_SHEET_QUERY = "(max-width: 1279.98px)";

export function InspectorFrame({
  rowId,
  heading,
  closeLabel,
  onClose,
  footer,
  footerKey,
  children,
}: Readonly<{
  /** The row the inspector belongs to: focus returns to its link on close. */
  rowId: string;
  heading: ReactNode;
  closeLabel: string;
  onClose: () => void;
  footer?: ReactNode;
  /**
   * Names the footer's current set of actions. When it changes (a write settles the entry and its
   * actions unmount), focus that fell to the page comes back to the inspector.
   */
  footerKey?: string;
  children: ReactNode;
}>): React.JSX.Element {
  const ref = useRef<HTMLElement>(null);
  // Declared first so its cleanup (the list stops being inert) runs before the focus return below.
  useSheetContainment(ref, INSPECTOR_SHEET_QUERY);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    return () => {
      const rows = document.querySelectorAll<HTMLElement>("a[data-prod-row]");
      for (const a of rows) if (a.dataset.prodRow === rowId) a.focus({ preventScroll: true });
    };
  }, [rowId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the footer's actions change.
  useEffect(() => {
    const el = ref.current;
    if (el && !el.contains(document.activeElement) && document.activeElement === document.body) {
      el.focus({ preventScroll: true });
    }
  }, [footerKey]);
  return (
    <>
      {/* Below 1280px the inspector is a slide-over: a dimmed page behind it, a click there closes. */}
      <div className="d-prod-scrim" data-sheet-keep="">
        <Scrim onClose={onClose} />
      </div>
      <aside
        ref={ref}
        className="d-insp d-prod-insp"
        aria-labelledby="d-prod-insp-h"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Tab" && isSheet(INSPECTOR_SHEET_QUERY)) {
            trapTab(e.currentTarget, e.nativeEvent);
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="d-insp__h">
          <h2 id="d-prod-insp-h">{heading}</h2>
          <span className="sp" />
          <CloseButton label={closeLabel} onClose={onClose} />
        </div>
        <div className="d-insp__b">{children}</div>
        {footer ? <div className="d-insp__f">{footer}</div> : null}
      </aside>
    </>
  );
}
