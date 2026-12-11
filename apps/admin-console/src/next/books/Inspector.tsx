import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { Ic } from "../icons";
import { isSheet, useSheetContainment } from "../today/RecordPanel";
import { trapTab } from "../ui";
import type { BooksCopy } from "./copy";
import { Mono } from "./parts";

/**
 * RT-1785 (Books B1) the end-edge inspector of a Books list (RT-1746 plan 3.2), on the Sales record
 * panel's rules: an end-edge panel on a desktop, a full-height sheet on a phone (CSS), focus moves in
 * on open, Esc closes it and focus returns to the row that opened it (`aria-current` link).
 */

export type { SetParams } from "../panel/useSetParams";

/** The search string of a row's link: the list's params with `sel` set to the row. */
export function rowSearch(params: URLSearchParams, ref: string): string {
  const next = new URLSearchParams(params);
  next.set("sel", ref);
  return `?${next.toString()}`;
}

/** Tab stays inside the sheet on a phone; Esc closes the inspector and goes no further. */
function onInspectorKey(e: KeyboardEvent<HTMLElement>, onClose: () => void): void {
  if (e.key === "Escape") {
    e.stopPropagation();
    onClose();
  } else if (e.key === "Tab" && isSheet()) {
    trapTab(e.currentTarget, e.nativeEvent);
  }
}

export function Inspector({
  c,
  title,
  reference,
  linkClass,
  onClose,
  children,
}: Readonly<{
  c: BooksCopy;
  title: string;
  /** The record's own reference, shown once it is read. */
  reference?: string;
  /** The class of the list's row links, to return focus on close. */
  linkClass: string;
  onClose: () => void;
  children: ReactNode;
}>): React.JSX.Element {
  const ref = useRef<HTMLElement>(null);
  // Declared first, so on close its cleanup lifts `inert` before the focus effect's cleanup runs.
  useSheetContainment(ref);
  useEffect(() => {
    // The row is found while it is still marked: on close the URL change unmarks it in the same
    // commit that unmounts the inspector, before this cleanup runs.
    const opener = document.querySelector<HTMLElement>(`a[aria-current="true"].${linkClass}`);
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [linkClass]);
  return (
    <aside
      ref={ref}
      className="d-insp d-books-insp"
      aria-labelledby="d-books-insp-h"
      tabIndex={-1}
      onKeyDown={(e) => onInspectorKey(e, onClose)}
    >
      <div className="d-insp__h">
        <h2 id="d-books-insp-h">
          {title}
          {reference ? (
            <>
              {" · "}
              <Mono value={reference} />
            </>
          ) : null}
        </h2>
        <span className="sp" />
        <button
          type="button"
          className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
          aria-label={c.close}
          onClick={onClose}
        >
          <Ic name="x" size="sm" />
        </button>
      </div>
      <div className="d-insp__b">{children}</div>
    </aside>
  );
}
