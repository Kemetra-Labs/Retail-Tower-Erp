import { formatMoney } from "@/i18n";
import type { CatalogMoney } from "@/lib/catalog-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useTodayCopy } from "../today/copy";
import { ReadError } from "../today/parts";
import { Pill, type PillKind } from "../ui";
import { LoadingPanel } from "../workspace";
import { type ProductsCopy, statusLabel } from "./copy";

/** Small shared parts of the Products workspace. Presentational only. */

/** An exact decimal price as the server sent it (no float, no rounding), or "No price". */
export function Price({
  c,
  money,
}: Readonly<{ c: ProductsCopy; money: CatalogMoney | null }>): React.JSX.Element {
  if (!money) return <span className="d-muted">{c.noPrice}</span>;
  return (
    <bdi dir="ltr" className="d-num d-prod-nowrap">
      {formatMoney(money.amount, money.currencyCode)}
    </bdi>
  );
}

/** A row's price cell; a price the server did not send is said to be not known. */
export function PriceCell({
  c,
  price,
}: Readonly<{ c: ProductsCopy; price: { known: boolean; money: CatalogMoney | null } }>) {
  return (
    <td className="r d-prod-price">
      {price.known ? (
        <Price c={c} money={price.money} />
      ) : (
        <span className="d-muted">{c.notKnown}</span>
      )}
    </td>
  );
}

const STATUS_KIND: Record<string, PillKind> = { active: "ok", inactive: "warn", retired: "info" };

export function StatusPill({
  c,
  status,
}: Readonly<{ c: ProductsCopy; status: string }>): React.JSX.Element {
  // Active is the default and the healthy state: it stays quiet (UX-10.29); pills only for the others.
  if (status === "active") return <span className="d-prod-quiet">{statusLabel(c, status)}</span>;
  return <Pill kind={STATUS_KIND[status] ?? "unknown"}>{statusLabel(c, status)}</Pill>;
}

/** The store's resolved availability: Enabled or Off (D5). */
export function Availability({
  c,
  enabled,
}: Readonly<{ c: ProductsCopy; enabled: boolean }>): React.JSX.Element {
  return <Pill kind={enabled ? "ok" : "unknown"}>{enabled ? c.enabled : c.off}</Pill>;
}

export function Loading({
  c,
  height = 160,
}: Readonly<{ c: ProductsCopy; height?: number }>): React.JSX.Element {
  return <LoadingPanel label={c.loadingLabel} height={height} />;
}

/** A titled empty or refused state: words, never a zero. */
export function Message({
  title,
  body,
  children,
  alert,
}: Readonly<{ title: string; body: string; children?: React.ReactNode; alert?: boolean }>) {
  return (
    <section className="d-panel">
      <div className="d-empty" role={alert ? "alert" : undefined}>
        <h3>{title}</h3>
        <p>{body}</p>
        {children}
      </div>
    </section>
  );
}

export interface ReadFailure {
  kind: string;
  requestId?: string;
}

/**
 * A read that failed with nothing on screen. 404 (and a refused id) is the one non-disclosing "not
 * available"; 401 an ended session; a 429 is said so (the shared banner owns the countdown);
 * anything else says so with the request id and a retry.
 */
export function FailureView({
  c,
  failure,
  retry,
  rejected,
}: Readonly<{
  c: ProductsCopy;
  failure: ReadFailure;
  retry: () => void;
  /** What a 400 on the first page shows (the filters); the product page has none. */
  rejected?: React.ReactNode;
}>): React.JSX.Element {
  const today = useTodayCopy();
  const rate = useRateLimit();
  if (failure.kind === "not-found") {
    return <Message title={c.notAvailableTitle} body={c.notAvailableBody} />;
  }
  if (failure.kind === "session") {
    return <Message title={c.sessionTitle} body={c.sessionBody} alert />;
  }
  if (failure.kind === "rejected" && rejected) return <>{rejected}</>;
  // The wait is said only while the shared Retry-After window runs; after it, a retry is offered.
  if (rate.active) {
    return (
      <section className="d-panel d-prod-line">
        <p className="d-muted">{c.rateLimited}</p>
      </section>
    );
  }
  return (
    <section className="d-panel">
      <ReadError c={today} requestId={failure.requestId} retry={retry} />
    </section>
  );
}
