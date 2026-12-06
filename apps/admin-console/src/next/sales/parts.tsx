import { useTodayCopy } from "../today/copy";
import { fmtAmount } from "../today/format";
import { PanelSkeleton, ReadError } from "../today/parts";
import type { SalesCopy } from "./copy";

/** Small shared parts of the Sales workspace. Presentational only. */

/** An exact decimal amount with its currency, Latin digits. `decimals` rounds half up, never via a float. */
export function Amt({
  value,
  code,
  decimals = 2,
}: Readonly<{ value: string; code: string; decimals?: number }>): React.JSX.Element {
  const today = useTodayCopy();
  return (
    <span>
      <span className="d-num">{fmtAmount(value, decimals)}</span>
      <span className="d-cur"> {today.currency(code)}</span>
    </span>
  );
}

/** The read failures every Sales read can answer with (a subset of the two summary error renders). */
export interface ReadFailure {
  kind: string;
  requestId?: string;
}

/**
 * A read that could not be made, in words: a 404 is a refused read and the element is left out with
 * one line (never zero); a 429 is owned by the shared banner; anything else says so with the request
 * id and a retry. Never a zero.
 */
export function FailurePanel({
  c,
  failure,
  retry,
  label,
}: Readonly<{
  c: SalesCopy;
  failure: ReadFailure;
  retry: () => void;
  label?: string;
}>): React.JSX.Element {
  const today = useTodayCopy();
  if (failure.kind === "not-found") {
    return (
      <section className="d-panel d-sales-refused" aria-label={label}>
        <p className="d-muted">{c.refusedLine}</p>
      </section>
    );
  }
  if (failure.kind === "rate-limited") {
    return (
      <section className="d-panel d-sales-refused" aria-label={label}>
        <p className="d-muted">{c.rateLimited}</p>
      </section>
    );
  }
  if (failure.kind === "range" || failure.kind === "field") {
    return (
      <section className="d-panel d-sales-refused" role="alert" aria-label={label}>
        <p className="d-muted">{c.rangeProblem}</p>
      </section>
    );
  }
  return (
    <section className="d-panel" aria-label={label}>
      <ReadError c={today} requestId={failure.requestId} retry={retry} />
    </section>
  );
}

export function Loading({
  c,
  height = 120,
}: Readonly<{ c: SalesCopy; height?: number }>): React.JSX.Element {
  return (
    <section className="d-panel" aria-busy="true" aria-label={c.loadingLabel}>
      <PanelSkeleton height={height} label={c.loadingLabel} />
    </section>
  );
}
