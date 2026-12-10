import type { PanelState } from "@/attention/usePanelQuery";
import { Ic } from "../icons";
import { useTodayCopy } from "../today/copy";
import { ReadError } from "../today/parts";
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
  list: { hasMore: boolean; isFetchingNextPage: boolean; loadMore: () => void };
  label: string;
}>): React.JSX.Element | null {
  if (!list.hasMore) return null;
  return (
    <div className="d-stock-pad">
      <Button onClick={list.loadMore} disabled={list.isFetchingNextPage}>
        {list.isFetchingNextPage ? c.loadingLabel : label}
      </Button>
    </div>
  );
}
