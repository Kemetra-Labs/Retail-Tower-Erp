import { useCallback, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { STORE_VALUES_PARAM } from "./logic";

/** Where focus goes when a panel closes: its opener, else a fallback (the section heading). */
export type PanelFocus = Record<string, { opener: string; fallback: string }>;

/**
 * RT-1740/RT-1741 the product page's one open panel (`?panel=stores`, `?panel=edit`). Opened by
 * the page's own button, a history entry is pushed, so Back (a phone's back gesture) closes it and
 * closing goes back one entry; a second close while that Back is pending is ignored (a held
 * Escape must not go back past the page). Opened by a link (the inspector, a deep link), closing
 * replaces the URL and stays on the page. After the panel has unmounted (the router may commit the
 * URL change later than the click), focus goes to its opener or the fallback: not left to the
 * overlay's own restore, because Safari does not focus a clicked button.
 */
export function usePanel(focus: PanelFocus): {
  panel: string | null;
  /** True when the open panel was opened by the page's own button (Back closes it). */
  pushed: () => boolean;
  open: (value: string) => void;
  close: () => void;
  /** The page went forward again to a pushed entry (the edit draft's Back): closing goes back. */
  markPushed: () => void;
} {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const panel = params.get(STORE_VALUES_PARAM);
  const pushed = useRef(false);
  const closing = useRef(false);
  const was = useRef(panel);
  const markPushed = useCallback(() => {
    pushed.current = true;
  }, []);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  useEffect(() => {
    const before = was.current;
    if (before && before !== panel) {
      const where = focusRef.current[before];
      const target = where
        ? (document.getElementById(where.opener) ?? document.getElementById(where.fallback))
        : null;
      if (target && !target.matches("button")) target.setAttribute("tabindex", "-1");
      target?.focus({ preventScroll: true });
    }
    if (!panel) {
      pushed.current = false;
      closing.current = false;
    }
    was.current = panel;
  }, [panel]);
  return {
    panel,
    pushed: () => pushed.current,
    markPushed,
    open: (value) => {
      const p = new URLSearchParams(params);
      p.set(STORE_VALUES_PARAM, value);
      pushed.current = true;
      setParams(p);
    },
    close: () => {
      if (closing.current) return;
      if (pushed.current) {
        closing.current = true;
        navigate(-1);
        return;
      }
      const p = new URLSearchParams(params);
      p.delete(STORE_VALUES_PARAM);
      setParams(p, { replace: true });
    },
  };
}
