import { useRateLimit } from "@/lib/useRateLimit";
import { useEffect } from "react";
import { Link } from "react-router";
import { useCopy } from "./copy";
import { Ic } from "./icons";
import { PanelSkeleton } from "./today/parts";
import { useMinutesSince } from "./useMinutesSince";

/** Parts the Sales and Stock workspaces share. Presentational only; each page passes its own copy. */

/** The "In the current console:" links of a workspace's tab row (already filtered by the caller). */
export function ClassicLinks({
  className,
  label,
  links,
}: Readonly<{ className: string; label: string; links: string[][] }>) {
  if (links.length === 0) return null;
  return (
    <span className={className}>
      <span className="d-muted">{label}:</span>
      {links.map(([to, text]) => (
        <Link key={to} to={to}>
          {text}
          <Ic name="arrow" size="sm" flip />
        </Link>
      ))}
    </span>
  );
}

interface BannerCopy {
  staleBanner: (minutes: number) => string;
  refresh: string;
  rateLimited: string;
}

const STALE_AFTER_MIN = 10;

export interface RefreshState {
  stale: boolean;
  minutes: number;
  rateActive: boolean;
  disabled: boolean;
}

/** A read older than ten minutes is stale; Refresh is off while a read runs or a 429 holds. */
export function useRefreshState(readAt: number | null, fetching: boolean): RefreshState {
  const rate = useRateLimit();
  const minutes = useMinutesSince(readAt ?? Date.now());
  return {
    stale: readAt !== null && minutes >= STALE_AFTER_MIN,
    minutes,
    rateActive: rate.active,
    disabled: fetching || rate.active,
  };
}

/** The stale-read banner (with a Refresh) and the shared rate-limit banner. */
export function StaleBanners({
  c,
  state: { stale, minutes, rateActive, disabled },
  refresh,
}: Readonly<{ c: BannerCopy; state: RefreshState; refresh: () => void }>) {
  return (
    <>
      {stale ? (
        <output className="d-linebanner d-linebanner--warn">
          <Ic name="info" />
          <span>{c.staleBanner(minutes)}</span>
          <span className="sp" />
          <button
            type="button"
            className="d-btn d-btn--sm"
            aria-disabled={disabled}
            onClick={() => !disabled && refresh()}
          >
            {c.refresh}
          </button>
        </output>
      ) : null}
      {rateActive ? (
        <output className="d-linebanner d-linebanner--warn">
          <Ic name="alert" />
          <span>{c.rateLimited}</span>
        </output>
      ) : null}
    </>
  );
}

/** The header Refresh button and its polite "Refreshing" status. */
export function RefreshAction({
  refresh,
  refreshing,
  disabled,
  label,
  busyLabel,
}: Readonly<{
  refresh: () => void;
  refreshing: boolean;
  disabled: boolean;
  label: string;
  busyLabel: string;
}>) {
  return (
    <div className="act">
      <button
        type="button"
        className="d-btn d-today-refresh"
        aria-label={label}
        aria-disabled={disabled}
        onClick={() => !disabled && refresh()}
      >
        <Ic name="retry" />
        <span className="lbl">{refreshing ? busyLabel : label}</span>
      </button>
      <output className="d-sr">{refreshing ? busyLabel : ""}</output>
    </div>
  );
}

/** The loading panel of a workspace view (a skeleton labelled for assistive tech). */
export function LoadingPanel({
  label,
  height = 120,
}: Readonly<{ label: string; height?: number }>): React.JSX.Element {
  return (
    <section className="d-panel" aria-busy="true" aria-label={label}>
      <PanelSkeleton height={height} label={label} />
    </section>
  );
}

/**
 * "Load more" for a keyset list; while the next page is on its way it says so and ignores clicks, and
 * during a rate-limit window it waits.
 */
export function LoadMoreButton({
  busy,
  onLoad,
  label,
  busyLabel,
}: Readonly<{ busy: boolean; onLoad: () => void; label: string; busyLabel: string }>) {
  // A user-started request waits out the shared Retry-After window (GatedButton's rule).
  const waiting = useRateLimit().active;
  const blocked = busy || waiting;
  return (
    <button
      type="button"
      className="d-btn d-btn--sm"
      aria-disabled={blocked}
      onClick={() => !blocked && onLoad()}
    >
      {busy ? busyLabel : label}
    </button>
  );
}

/**
 * A workspace page's document title: "<workspace> · <view>" (or the no-access title) · the preview
 * name. Set on every change, so a view switch renames the tab.
 */
export function useWorkspaceTitle(title: string, view: string, readable: boolean): void {
  const shell = useCopy();
  useEffect(() => {
    document.title = `${readable ? `${title} · ${view}` : shell.noAccessTitle} · ${shell.previewTitle}`;
  }, [title, view, readable, shell.noAccessTitle, shell.previewTitle]);
}
