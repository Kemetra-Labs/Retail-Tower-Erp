import type { PanelState } from "@/attention/usePanelQuery";
import { Link, useNavigate } from "react-router";
import { Ic } from "../icons";
import { useTodayCopy } from "../today/copy";
import { ReadError } from "../today/parts";
import type { ScopeStores } from "../types";
import { Button } from "../ui";
import { LoadingPanel } from "../workspace";
import type { StockCopy } from "./copy";

/** Small shared parts of the Stock workspace. Presentational only. */

export function Loading({
  c,
  height = 120,
}: Readonly<{ c: StockCopy; height?: number }>): React.JSX.Element {
  return <LoadingPanel label={c.loadingLabel} height={height} />;
}

/**
 * A read that was refused (403 or 404) leaves its element out with one line, never a zero; a 429 is
 * owned by the shared banner; anything else says so with the request id and a retry.
 */
export function Refused({
  c,
  label,
}: Readonly<{ c: StockCopy; label: string }>): React.JSX.Element {
  return (
    <section className="d-panel d-stock-refused" aria-label={label}>
      <p className="d-muted">{c.refusedLine}</p>
    </section>
  );
}

function FailureOf({
  c,
  state,
  label,
}: Readonly<{
  c: StockCopy;
  state: Extract<PanelState<unknown>, { status: "error" }>;
  label: string;
}>): React.JSX.Element {
  const today = useTodayCopy();
  if (state.failure.cause === "rateLimited") {
    return (
      <section className="d-panel d-stock-refused" aria-label={label}>
        <p className="d-muted">{c.rateLimited}</p>
      </section>
    );
  }
  return (
    <section className="d-panel" aria-label={label}>
      <ReadError c={today} requestId={state.requestId} retry={state.retry} />
    </section>
  );
}

/** The ordinary non-ready states of a panel read, or null when it is ready. */
export function NotReady({
  c,
  state,
  label,
  height,
}: Readonly<{
  c: StockCopy;
  state: PanelState<unknown>;
  label: string;
  height?: number;
}>): React.JSX.Element | null {
  if (state.status === "loading") return <Loading c={c} height={height} />;
  if (state.status === "hidden") return <Refused c={c} label={label} />;
  if (state.status === "error") return <FailureOf c={c} state={state} label={label} />;
  return null;
}

export function Note({
  tone = "info",
  children,
}: Readonly<{ tone?: "info" | "warn"; children: React.ReactNode }>): React.JSX.Element {
  return (
    <output className={`d-linebanner${tone === "warn" ? " d-linebanner--warn" : ""}`}>
      <Ic name={tone === "warn" ? "alert" : "info"} />
      <span>{children}</span>
    </output>
  );
}

/** "Load more" under a keyset-paged list: hidden when nothing is left, busy while a page reads. */
export function LoadMore({
  c,
  list,
  label,
}: Readonly<{
  c: StockCopy;
  list: {
    hasMore: boolean;
    isFetchingNextPage: boolean;
    /** Any read in flight (a Refresh included): Load more waits for it. */
    isFetching?: boolean;
    loadMore: () => void;
  };
  label: string;
}>): React.JSX.Element | null {
  if (!list.hasMore) return null;
  return (
    <div className="d-stock-pad">
      <Button onClick={list.loadMore} disabled={list.isFetching ?? list.isFetchingNextPage}>
        {list.isFetchingNextPage ? c.loadingLabel : label}
      </Button>
    </div>
  );
}

/** A page that cannot be shown: the title and one line, never a read. */
export function Unavailable({
  title,
  body,
}: Readonly<{ title: string; body: string }>): React.JSX.Element {
  return (
    <section className="d-panel">
      <div className="d-empty">
        <h3>{title}</h3>
        <p>{body}</p>
      </div>
    </section>
  );
}

function StoresFailed({ retry }: Readonly<{ retry: () => void }>): React.JSX.Element {
  const today = useTodayCopy();
  return (
    <section className="d-panel d-stock-pad">
      <ReadError c={today} retry={retry} />
    </section>
  );
}

/** A store page waits for the caller's store list: loading or failed, else null. */
export function storesWait(c: StockCopy, stores: ScopeStores): React.JSX.Element | null {
  if (stores.state === "loading") return <Loading c={c} height={160} />;
  if (stores.state === "error") return <StoresFailed retry={stores.retry} />;
  return null;
}

/** The stores in scope as links (only the active store when one is set), with its read states. */
export function StoreLinks({
  c,
  stores,
  activeStoreId,
  to,
  openLabel,
}: Readonly<{
  c: StockCopy;
  stores: ScopeStores;
  activeStoreId: string | null;
  to: (storeId: string) => string;
  openLabel: string;
}>): React.JSX.Element {
  const rows = stores.rows.filter((s) => activeStoreId === null || s.id === activeStoreId);
  return (
    <>
      {stores.state === "loading" ? <p className="d-muted d-stock-pad">{c.loadingLabel}</p> : null}
      {stores.state === "error" ? (
        <div className="d-today-readerr d-stock-pad" role="alert">
          <Ic name="alert" size="sm" />
          <span>{c.couldNot}.</span>
          <button type="button" className="d-btn d-btn--sm" onClick={stores.retry}>
            {c.retry}
          </button>
        </div>
      ) : null}
      {stores.state === "ready" && rows.length === 0 ? (
        <p className="d-muted d-stock-pad">{c.noStoresInScope}</p>
      ) : null}
      <ul className="d-stock-stores">
        {rows.map((s) => (
          <li key={s.id}>
            <Link className="d-btn d-btn--text d-btn--sm" to={to(s.id)}>
              <bdi>{s.name ?? s.id}</bdi>
              <span className="d-sr"> — {openLabel}</span>
              <Ic name="arrow" size="sm" flip />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * Opens a form filled in from a row; the person reviews and saves it there. A button, not a link:
 * what it carries is not in the address, so a new tab would open an empty form.
 */
export function DraftButton({
  label,
  name,
  to,
  state,
}: Readonly<{ label: string; name: string; to: string; state: unknown }>): React.JSX.Element {
  const navigate = useNavigate();
  return (
    <span className="d-reorder-draft">
      <Button size="sm" aria-label={name} onClick={() => void navigate(to, { state })}>
        {label}
      </Button>
    </span>
  );
}
