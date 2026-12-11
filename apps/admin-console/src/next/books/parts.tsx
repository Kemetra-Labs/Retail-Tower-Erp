import { type MessageKey, useLocale, useT } from "@/i18n";
import type { StatusView, Tone } from "@/lib/erpStatusLogic";
import type { QuarantinedSale } from "@/lib/sale-quarantine-queries";
import type { ReactNode } from "react";
import { Mono } from "../panel/Mono";
import { Amt } from "../sales/parts";
import { FilterSelect } from "../sales/writeParts";
import { useTodayCopy } from "../today/copy";
import { dateTimeYearLabel } from "../today/format";
import { Panel, ReadError } from "../today/parts";
import type { ScopeStoreRow } from "../types";
import { Pill, type PillKind } from "../ui";
import { LoadMoreButton, LoadingPanel } from "../workspace";
import type { BooksCopy } from "./copy";

/** RT-1785 (Books B1) small shared parts of the Books workspace. Presentational only. */

export { Mono };

const TONE_PILL: Readonly<Record<Tone, PillKind>> = {
  success: "ok",
  warning: "warn",
  danger: "crit",
  info: "info",
  neutral: "unknown",
};

/** A classic status (label key + tone) as a VNext pill: the label carries the meaning, not colour. */
export function StatusPill({ view }: Readonly<{ view: StatusView }>): React.JSX.Element {
  const t = useT();
  return <Pill kind={TONE_PILL[view.tone]}>{t(view.labelKey)}</Pill>;
}

const BADGE_PILL: Readonly<Record<string, PillKind>> = {
  "": "info",
  "badge--pending": "info",
  "badge--warning": "warn",
  "badge--danger": "crit",
};

/**
 * A sync or quarantine state as a pill. A settled state reads neutral ("info"), never a green
 * "all good": synced is not posted (RT-642).
 */
export function BadgePill({
  view,
}: Readonly<{ view: { labelKey: MessageKey; badge: string } }>): React.JSX.Element {
  const t = useT();
  return <Pill kind={BADGE_PILL[view.badge] ?? "unknown"}>{t(view.labelKey)}</Pill>;
}

/** The read failures of the Books reads, by the hooks' own kinds. */
export interface BooksFailure {
  kind: string;
  requestId?: string;
}

/** Refusals that read "not available" and nothing more (the mapping reads call 403/404 "unavailable"). */
const NOT_AVAILABLE: ReadonlySet<string> = new Set(["not-found", "forbidden", "unavailable"]);

/**
 * A read that could not be made, in words: a 404 (or a malformed value never sent) is "not
 * available" and nothing else (non-disclosing); a 401 is the session's own recovery; anything else
 * says so with the request id and a retry.
 */
export function FailureBlock({
  c,
  failure,
  retry,
  notFound,
}: Readonly<{
  c: BooksCopy;
  failure: BooksFailure;
  retry: () => void;
  /** What a 404 reads as here ("not available" by default). */
  notFound?: string;
}>): React.JSX.Element {
  const today = useTodayCopy();
  if (NOT_AVAILABLE.has(failure.kind)) {
    return <p className="d-muted d-books-note">{notFound ?? c.notAvailable}</p>;
  }
  if (failure.kind === "rate-limited") {
    return <p className="d-muted d-books-note">{c.rateLimited}</p>;
  }
  return <ReadError c={today} requestId={failure.requestId} retry={retry} />;
}

export function Loading({
  c,
  height = 120,
}: Readonly<{ c: BooksCopy; height?: number }>): React.JSX.Element {
  return <LoadingPanel label={c.loadingLabel} height={height} />;
}

/** A Books panel: the workspace panel with an optional note under its heading. */
export function BooksPanel({
  id,
  title,
  note,
  aside,
  children,
}: Readonly<{
  id: string;
  title: string;
  note?: string;
  aside?: ReactNode;
  children: ReactNode;
}>): React.JSX.Element {
  return (
    <Panel id={id} title={title} aside={aside}>
      {note ? <p className="d-muted d-books-note">{note}</p> : null}
      <div className="d-books-body">{children}</div>
    </Panel>
  );
}

/** The foot of a keyset list: how many are shown, a retry for a failed page, and Load more. */
export function ListFoot({
  c,
  count,
  hasMore,
  busy,
  inlineError,
  onLoad,
  onRetry,
}: Readonly<{
  c: BooksCopy;
  count: number;
  hasMore: boolean;
  busy: boolean;
  inlineError: boolean;
  onLoad: () => void;
  onRetry: () => void;
}>): React.JSX.Element {
  return (
    <div className="d-tfoot d-books-foot">
      <span className="d-muted">
        <span className="d-tnum">{c.shown(count)}</span>
        {hasMore ? "" : ` · ${c.endOfList}`}
      </span>
      {inlineError ? (
        <button type="button" className="d-btn d-btn--sm" onClick={onRetry}>
          {c.retry}
        </button>
      ) : null}
      {hasMore ? (
        <LoadMoreButton busy={busy} onLoad={onLoad} label={c.loadMore} busyLabel={c.loadingMore} />
      ) : null}
    </div>
  );
}

/** A store's name from the caller's roster; a store outside it reads "unknown store" with its id. */
export function StoreName({
  c,
  stores,
  id,
}: Readonly<{ c: BooksCopy; stores: readonly ScopeStoreRow[]; id: string }>): React.JSX.Element {
  const name = stores.find((s) => s.id.toLowerCase() === id.toLowerCase())?.name;
  if (name) return <bdi dir="auto">{name}</bdi>;
  return (
    <span>
      {c.unknownStore} <Mono value={id} />
    </span>
  );
}

/**
 * The store filter: all of the caller's stores, then each store of the roster. A `?store=` the
 * roster does not list stays selectable, so its "not available" answer is visible. Hidden when the
 * shell's active store fixes the scope.
 */
export function StoreFilter({
  c,
  stores,
  value,
  onChange,
}: Readonly<{
  c: BooksCopy;
  stores: readonly ScopeStoreRow[];
  value: string;
  onChange: (storeId: string) => void;
}>): React.JSX.Element {
  const listed = value && !stores.some((s) => s.id === value) ? [...stores, { id: value }] : stores;
  return (
    <FilterSelect
      className="d-books-sel"
      label={c.store}
      value={value}
      onChange={onChange}
      options={[["", c.allStores], ...listed.map((s) => [s.id, s.name ?? s.id] as const)]}
    />
  );
}

/** A refused sale's total as the till sent it, or "not recorded". */
export function Total({ c, item }: Readonly<{ c: BooksCopy; item: QuarantinedSale }>) {
  const { posTotal, currencyCode } = item.summary;
  if (posTotal === null) return <span className="d-muted">{c.notRecorded}</span>;
  return <Amt value={posTotal} code={currencyCode ?? ""} />;
}

/** A dated fact with its year (a mapping or a run can be old), or what its absence means here. */
export function When({
  at,
  none,
}: Readonly<{ at: string | null | undefined; none: MessageKey }>): React.JSX.Element {
  const t = useT();
  const locale = useLocale();
  if (!at) return <span className="d-muted">{t(none)}</span>;
  return <span className="d-tnum">{dateTimeYearLabel(at, locale)}</span>;
}
