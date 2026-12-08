import { useCallback, useEffect, useRef, useState } from "react";
import { type NavigateFunction, useLocation, useNavigate, useSearchParams } from "react-router";
import { STORE_VALUES_PARAM } from "./logic";

/** Where focus goes when a panel closes: its opener, else a fallback (the section heading). */
export type PanelFocus = Record<string, { opener: string; fallback: string }>;

/** What a panel form's write reports: started, or settled as saved or failed. */
export type PanelWrite = "busy" | "saved" | "failed";

/** The history-state mark of an entry this page pushed for a panel (Back from it closes the panel). */
const PANEL_MARK = "vnextPanel";

function stateObject(state: unknown): Record<string, unknown> {
  return typeof state === "object" && state !== null ? (state as Record<string, unknown>) : {};
}

function isMarked(state: unknown): boolean {
  return stateObject(state)[PANEL_MARK] === true;
}

function searchWith(params: URLSearchParams, value: string | null): string {
  const p = new URLSearchParams(params);
  if (value === null) p.delete(STORE_VALUES_PARAM);
  else p.set(STORE_VALUES_PARAM, value);
  const s = p.toString();
  return s ? `?${s}` : "";
}

interface Latest {
  url: string | null;
  params: URLSearchParams;
  state: unknown;
  alive: boolean;
}

/**
 * RT-1744 a panel opened by a link (the inspector, a pasted URL) gets its own history entry: the
 * entry is rewritten once to the page without the panel and the panel's entry is pushed, so Back
 * closes the panel and stays on the page, as for the page's own button. The panel is held shown
 * meanwhile (no flicker, no focus jump). Only a panel that shows is rewritten, and only an entry
 * this page did not push itself (a reload or Forward onto a pushed entry keeps it).
 */
function useDeepLinkEntry(
  latest: { current: Latest },
  navigate: NavigateFunction,
  shows: (value: string) => boolean,
): string | null {
  const [held, setHeld] = useState<string | null>(null);
  const started = useRef(false);
  const showsRef = useRef(shows);
  showsRef.current = shows;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const { url, params, state } = latest.current;
    if (!url || isMarked(state) || !showsRef.current(url)) return;
    setHeld(url);
    const base = stateObject(state);
    void (async () => {
      await navigate({ search: searchWith(params, null) }, { replace: true, state: base });
      if (latest.current.alive) {
        await navigate(
          { search: searchWith(params, url) },
          { state: { ...base, [PANEL_MARK]: true } },
        );
      }
      if (latest.current.alive) setHeld(null);
    })();
  }, [latest, navigate]);
  return held;
}

/**
 * RT-1744 a panel whose form has a write in flight stays shown when Back takes `?panel` off the URL.
 * Saved: the hold ends and the panel closes where it is. Failed: the page goes forward again to the
 * panel's entry (the form keeps its values and error) and the hold ends once the URL has it back.
 */
function useWriteHold(
  latest: { current: Latest },
  navigate: NavigateFunction,
): { held: string | null; hold: (value: string, write: PanelWrite) => void; release: () => void } {
  const [held, setHeld] = useState<string | null>(null);
  const returning = useRef<string | null>(null);
  const url = latest.current.url;
  useEffect(() => {
    if (returning.current && url === returning.current) {
      returning.current = null;
      setHeld(null);
    }
  }, [url]);
  const hold = useCallback(
    (value: string, write: PanelWrite) => {
      if (write === "busy") {
        setHeld(value);
        return;
      }
      if (write === "failed" && latest.current.url !== value && latest.current.alive) {
        returning.current = value;
        void navigate(1);
        return;
      }
      setHeld(null);
    },
    [latest, navigate],
  );
  const release = useCallback(() => setHeld(null), []);
  return { held, hold, release };
}

/**
 * RT-1740/RT-1741 the product page's one open panel (`?panel=stores|edit|codes`). Opening pushes a
 * marked history entry, so Back (a phone's back gesture) closes it and closing goes back one entry;
 * a second close while that Back is pending is ignored (a held Escape must not go back past the
 * page). A linked panel gets such an entry too (RT-1744). After the panel has unmounted, focus goes
 * to its opener or the fallback: not left to the overlay's own restore, because Safari does not
 * focus a clicked button. Navigation stops when the page unmounts (a late write callback must not
 * move the page the person has gone to).
 */
export function usePanel(
  focus: PanelFocus,
  shows: (value: string) => boolean = () => true,
): {
  panel: string | null;
  open: (value: string) => void;
  close: () => void;
  /** A panel form's write started or settled (RT-1744). */
  hold: (value: string, write: PanelWrite) => void;
} {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const url = params.get(STORE_VALUES_PARAM);
  const latest = useRef<Latest>({ url, params, state: location.state, alive: true });
  latest.current = { url, params, state: location.state, alive: latest.current.alive };
  useEffect(() => {
    const now = latest.current;
    now.alive = true;
    return () => {
      latest.current.alive = false;
    };
  }, []);
  const linked = useDeepLinkEntry(latest, navigate, shows);
  const write = useWriteHold(latest, navigate);
  const panel = url ?? linked ?? write.held;
  const closing = useRef(false);
  const was = useRef(panel);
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
    if (!panel) closing.current = false;
    was.current = panel;
  }, [panel]);
  return {
    panel,
    hold: write.hold,
    open: (value) => {
      void navigate(
        { search: searchWith(latest.current.params, value) },
        { state: { [PANEL_MARK]: true } },
      );
    },
    close: () => {
      const now = latest.current;
      if (closing.current || !now.alive) return;
      if (now.url === null) {
        // Back already took the panel off the URL while a write was in flight: close where it is.
        write.release();
        return;
      }
      if (isMarked(now.state)) {
        closing.current = true;
        void navigate(-1);
        return;
      }
      void navigate({ search: searchWith(now.params, null) }, { replace: true, state: now.state });
    },
  };
}
