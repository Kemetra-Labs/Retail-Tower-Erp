import { useCallback, useEffect, useRef, useState } from "react";
import { type NavigateFunction, useLocation, useNavigate, useSearchParams } from "react-router";
import { PANEL_PARAM } from "./param";

/** Where focus goes when a panel closes: its opener, else a fallback (the section heading). */
export type PanelFocus = Record<string, { opener: string; fallback: string }>;

/** What a panel form's write reports: started, or settled as saved or failed. */
export type PanelWrite = "busy" | "saved" | "failed";

/** The history-state mark of an entry this page pushed for a panel (Back from it closes the panel). */
const PANEL_MARK = "vnextPanel";

/**
 * RTV-65: the history-state key for what a link hands to the panel it opens. It stays on the panel's
 * own entry: the page under it, and a panel opened from there, never see it.
 */
export const PANEL_DATA = "vnextPanelData";

/**
 * RT-1814: the history state of a link that opens another page's panel as if pushed by it, so the
 * panel's close (Cancel, Escape, Back) goes back to the page the link was on.
 */
export const pushedPanelState: Readonly<Record<string, boolean>> = { [PANEL_MARK]: true };

/** RT-1814: whether this entry was pushed for a panel (its close goes back one entry). */
export const isPushedPanel = (state: unknown): boolean => isMarked(state);

function stateObject(state: unknown): Record<string, unknown> {
  return typeof state === "object" && state !== null ? (state as Record<string, unknown>) : {};
}

function isMarked(state: unknown): boolean {
  return stateObject(state)[PANEL_MARK] === true;
}

function searchWith(params: URLSearchParams, value: string | null): string {
  const p = new URLSearchParams(params);
  if (value === null) p.delete(PANEL_PARAM);
  else p.set(PANEL_PARAM, value);
  const s = p.toString();
  return s ? `?${s}` : "";
}

interface Latest {
  url: string | null;
  params: URLSearchParams;
  hash: string;
  state: unknown;
  alive: boolean;
}

/**
 * Whether the page has had a user activation. Chrome skips, on its own Back button, an entry that
 * pushed another without one (its history-manipulation intervention), so a pasted link waits for
 * the first click or key before it gets its entry. Where the API is missing, act at once.
 */
function hasBeenActive(): boolean {
  const ua = (globalThis.navigator as { userActivation?: { hasBeenActive: boolean } } | undefined)
    ?.userActivation;
  return ua === undefined || ua.hasBeenActive;
}

/** Events that can activate the page (a touch activates on pointerup, not on pointerdown). */
const ACTIVATING = ["keydown", "pointerdown", "pointerup", "click"] as const;

/**
 * Run `then` now if the page has had a user activation, else after the first event that really
 * activated it (a touch that only scrolled does not).
 */
function afterActivation(then: () => void): void {
  if (hasBeenActive()) {
    then();
    return;
  }
  const check = () => {
    if (!hasBeenActive()) return;
    for (const type of ACTIVATING) window.removeEventListener(type, check, true);
    then();
  };
  for (const type of ACTIVATING) window.addEventListener(type, check, true);
}

/**
 * RT-1744 a panel opened by a link (the inspector, a pasted URL) gets its own history entry: the
 * entry is rewritten once to the page without the panel and the panel's entry is pushed, so Back
 * closes the panel and stays on the page, as for the page's own button. The panel is held shown
 * meanwhile (no flicker, no focus jump). Only a panel that shows is rewritten, and only an entry
 * this page did not push itself (a reload or Forward onto a pushed entry keeps it). A close asked
 * between the two steps is kept: the panel's entry is then not pushed.
 */
function useDeepLinkEntry(
  latest: { current: Latest },
  navigate: NavigateFunction,
  shows: (value: string) => boolean,
): { held: string | null; cancel: () => void } {
  const [held, setHeld] = useState<string | null>(null);
  const started = useRef(false);
  const cancelled = useRef(false);
  const showsRef = useRef(shows);
  showsRef.current = shows;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const { url, state } = latest.current;
    if (!url || isMarked(state) || !showsRef.current(url)) return;
    const rewrite = async () => {
      const now = latest.current;
      if (!now.alive || now.url !== url || isMarked(now.state)) return;
      setHeld(url);
      const base = stateObject(now.state);
      const { [PANEL_DATA]: _handed, ...below } = base;
      await navigate(
        { search: searchWith(now.params, null), hash: now.hash },
        { replace: true, state: below },
      );
      // The page re-renders later than the router commits, so `latest` may not show the replace
      // yet: only an unmount or a close asked in between stops the push.
      if (latest.current.alive && !cancelled.current) {
        await navigate(
          { search: searchWith(now.params, url), hash: now.hash },
          { state: { ...base, [PANEL_MARK]: true } },
        );
      }
      if (latest.current.alive) setHeld(null);
    };
    afterActivation(() => void rewrite());
  }, [latest, navigate]);
  const cancel = useCallback(() => {
    cancelled.current = true;
    setHeld(null);
  }, []);
  return { held, cancel };
}

/**
 * RT-1744 a panel whose form has a write in flight stays shown when Back takes `?panel` off the URL.
 * Saved: the hold ends and the panel closes where it is. Failed: the panel's entry is pushed again
 * from where the page is now (its old entry need not be the next one; the push replaces what was
 * ahead), the form keeps its values and error, and the hold ends once the URL has it.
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
        const now = latest.current;
        void navigate(
          { search: searchWith(now.params, value), hash: now.hash },
          { state: { ...stateObject(now.state), [PANEL_MARK]: true } },
        );
        return;
      }
      setHeld(null);
    },
    [latest, navigate],
  );
  const release = useCallback(() => setHeld(null), []);
  return { held, hold, release };
}

/** An opener that went away or was disabled meanwhile cannot take focus back. */
function usable(el: HTMLElement | null): HTMLElement | null {
  return el && !el.matches(":disabled") ? el : null;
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
  /**
   * Open a panel. `replace` swaps the open panel's entry for this one (a done step handing over to
   * the next action), so Back still leaves the panel in one step. False when the page is gone.
   */
  open: (value: string, options?: { replace?: boolean }) => boolean;
  close: () => void;
  /** A panel form's write started or settled (RT-1744). */
  hold: (value: string, write: PanelWrite) => void;
} {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const url = params.get(PANEL_PARAM);
  const seen = { url, params, hash: location.hash, state: location.state };
  const latest = useRef<Latest>({ ...seen, alive: true });
  latest.current = { ...seen, alive: latest.current.alive };
  useEffect(() => {
    const now = latest.current;
    now.alive = true;
    return () => {
      latest.current.alive = false;
    };
  }, []);
  const linked = useDeepLinkEntry(latest, navigate, shows);
  const write = useWriteHold(latest, navigate);
  const panel = url ?? linked.held ?? write.held;
  const closing = useRef(false);
  const was = useRef(panel);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  useEffect(() => {
    const before = was.current;
    if (before && before !== panel) {
      const where = focusRef.current[before];
      const target = where
        ? (usable(document.getElementById(where.opener)) ?? document.getElementById(where.fallback))
        : null;
      if (target && !target.matches("button")) target.setAttribute("tabindex", "-1");
      target?.focus({ preventScroll: true });
    }
    // The Back asked for has landed, on the page or on the panel this one was opened from.
    closing.current = false;
    was.current = panel;
  }, [panel]);
  return {
    panel,
    hold: write.hold,
    open: (value, options) => {
      const now = latest.current;
      // As `close`: a late callback (a reissue answered after the page was left) moves nothing.
      if (!now.alive) return false;
      const replace = options?.replace === true && now.url !== null;
      void navigate(
        { search: searchWith(now.params, value), hash: now.hash },
        replace
          ? {
              replace: true,
              state: { ...stateObject(now.state), [PANEL_MARK]: isMarked(now.state) },
            }
          : { state: { [PANEL_MARK]: true } },
      );
      return true;
    },
    close: () => {
      const now = latest.current;
      if (closing.current || !now.alive) return;
      if (now.url === null) {
        // Back took the panel off the URL while a write was in flight, or a linked panel is between
        // its two history steps: close where it is.
        write.release();
        linked.cancel();
        return;
      }
      if (isMarked(now.state)) {
        closing.current = true;
        void navigate(-1);
        return;
      }
      // Not yet given its own entry (a linked panel before the first click or key): never push it.
      linked.cancel();
      void navigate(
        { search: searchWith(now.params, null), hash: now.hash },
        { replace: true, state: now.state },
      );
    },
  };
}
