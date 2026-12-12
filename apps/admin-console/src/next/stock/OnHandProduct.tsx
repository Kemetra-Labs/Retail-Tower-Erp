import { useOverviewSession } from "@/attention/useOverviewPanels";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type Locale, type MessageKey, useT } from "@/i18n";
import type { OnHand, TrackingIdentity } from "@/lib/inventory-queries";
import { canMoveStock } from "@/lib/statusMoveLogic";
import {
  type InventoryScope,
  type PagedState,
  type ProductTarget,
  type ReadState,
  useOnHand,
  useTrackingIdentities,
} from "@/stock-core/inventoryRead";
import {
  canReadTracking,
  insightOf,
  inventoryStatusKey,
  isHiddenSection,
  isNegative,
  trackingKindKey,
} from "@/stock-core/inventoryReadLogic";
import { useProductNames } from "@/stock-core/useCounts";
import { useIsFetching } from "@tanstack/react-query";
import { Link } from "react-router";
import { Ic } from "../icons";
import { fmtQty } from "../quantity";
import { shortRef } from "../today/format";
import { Panel } from "../today/parts";
import type { StockCopy } from "./copy";
import { CountReadError, Mono } from "./countParts";
import { LoadMore, Loading, Note } from "./parts";

/**
 * RT-1806 S-B2 (D3) one product's on-hand at one store in VNext Stock
 * (`/next/stock/onhand/:storeId/:productId`), on the classic reads (`getOnHand`, RT-728/RT-1579,
 * and `listTrackingIdentities` for owner / tenant_admin). Read-only: the status move stays on the
 * classic console, linked. Quantities are the server's strings (padding zeros trimmed, never
 * parsed, summed or clamped); a read with no answer is Unknown, never zero. ERP Book is ERPNext's
 * own quantity: no per-product read of it exists, so it is labelled and linked, never numbered.
 */

const ONHAND_KEYS = {
  failed: "inventory.onHand.loadFailed",
  notFound: "inventory.product.notFound",
} as const;
const TRACKING_KEYS = {
  failed: "inventory.tracking.loadFailed",
  notFound: "inventory.product.notFound",
} as const;

type Availability = OnHand["availability"];

function Qty({ value, unit }: Readonly<{ value: string; unit?: string | null }>) {
  return (
    <>
      <bdi dir="ltr" className="d-num">
        {fmtQty(value)}
      </bdi>
      {unit ? <span className="d-muted"> {unit}</span> : null}
    </>
  );
}

/**
 * The as-of time in the store's own zone. `storeZone` is false when the store has no zone or
 * the zone is not one the browser knows: the time is then in the viewer's zone, and said so.
 */
function asOfLabel(
  iso: string,
  locale: Locale,
  timeZone: string | null | undefined,
): { text: string; storeZone: boolean } {
  const opts: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  const tag = locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB";
  const viewer = {
    text: new Intl.DateTimeFormat(tag, opts).format(new Date(iso)),
    storeZone: false,
  };
  if (!timeZone) return viewer;
  try {
    const text = new Intl.DateTimeFormat(tag, { ...opts, timeZone }).format(new Date(iso));
    return { text, storeZone: true };
  } catch {
    return viewer;
  }
}

function Unknown() {
  const t = useT();
  return <span className="d-muted">{t("inventory.value.unknown")}</span>;
}

// --- On-hand panel ----------------------------------------------------------------------

function ByStatus({ onHand }: Readonly<{ onHand: OnHand }>) {
  const t = useT();
  const caption = t("inventory.onHand.byStatus");
  return (
    <table className="d-table">
      <caption className="d-sr">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{t("inventory.onHand.col.status")}</th>
          <th scope="col" className="r">
            {t("inventory.onHand.col.quantity")}
          </th>
        </tr>
      </thead>
      <tbody>
        {onHand.statusQuantities.map((row) => (
          <tr key={row.inventoryStatus}>
            <th scope="row">{t(inventoryStatusKey(row.inventoryStatus))}</th>
            <td className="r">
              <Qty value={row.quantity} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ErpBook({ storeId }: Readonly<{ storeId: string }>) {
  const t = useT();
  // Only the system-detail roles see this row, and every one of them reads Differences.
  return (
    <div className="d-stock-pad">
      <dl className="d-stock-meta">
        <div>
          <dt>{t("inventory.onHand.erpBook")}</dt>
          <dd>
            <Link to={`/next/stock/diff/${storeId}`}>{t("inventory.onHand.erpBookLink")}</Link>
          </dd>
        </div>
      </dl>
      <p className="d-muted">{t("inventory.onHand.erpBookNote")}</p>
    </div>
  );
}

function OnHandPanel({
  c,
  read,
  storeId,
  showSystem,
}: Readonly<{ c: StockCopy; read: ReadState<OnHand>; storeId: string; showSystem: boolean }>) {
  const t = useT();
  let body: React.JSX.Element;
  if (read.isLoading) {
    body = <Loading c={c} height={120} />;
  } else if (read.data) {
    body = (
      <>
        {read.data.negativeBalance ? (
          <div className="d-stock-pad">
            <Note tone="warn">{t("inventory.onHand.negative")}</Note>
          </div>
        ) : null}
        <ByStatus onHand={read.data} />
        <p className="d-muted d-stock-pad">{t("inventory.onHand.note")}</p>
        {showSystem ? <ErpBook storeId={storeId} /> : null}
        {read.inlineError ? (
          <div className="d-stock-pad">
            <CountReadError
              error={read.inlineError}
              keys={ONHAND_KEYS}
              retry={read.retry}
              retryLabel={c.retry}
            />
          </div>
        ) : null}
      </>
    );
  } else {
    // No answer: the quantity is Unknown, never shown as zero.
    body = (
      <div className="d-stock-pad">
        <p data-testid="onhand-physical">
          {t("inventory.onHand.physical")}: <Unknown />
        </p>
        {read.error ? (
          <CountReadError
            error={read.error}
            keys={ONHAND_KEYS}
            retry={read.retry}
            retryLabel={c.retry}
          />
        ) : null}
      </div>
    );
  }
  return (
    <Panel id="d-onhand-figures-h" title={t("inventory.onHand.title")}>
      {body}
    </Panel>
  );
}

// --- Stock quantities panel ---------------------------------------------------------------

interface Line {
  id: string;
  label: MessageKey;
  hint?: MessageKey;
  value: string;
  total?: boolean;
}

function Group({
  title,
  lines,
  unit,
}: Readonly<{ title: MessageKey; lines: readonly Line[]; unit: string | null | undefined }>) {
  const t = useT();
  return (
    <div className="d-stock-pad">
      <h3 className="d-onhand-group">{t(title)}</h3>
      <dl className="d-onhand-ledger">
        {lines.map((l) => (
          <div key={l.id} className={l.total ? "d-onhand-total" : undefined}>
            <dt>
              {t(l.label)}
              {l.hint ? (
                <>
                  <span className="d-sr">. </span>
                  <span className="d-muted d-onhand-hint">{t(l.hint)}</span>
                </>
              ) : null}
            </dt>
            <dd data-testid={`onhand-${l.id}`}>
              <Qty value={l.value} unit={unit} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function OnOrder({ a, unit }: Readonly<{ a: Availability; unit: string | null | undefined }>) {
  const t = useT();
  return (
    <div className="d-stock-pad">
      <dl className="d-onhand-ledger">
        <div>
          <dt>
            {t("inventory.availability.onOrder")}
            <span className="d-sr">. </span>
            <span className="d-muted d-onhand-hint">
              {t("inventory.availability.hint.onOrder")}
            </span>
          </dt>
          <dd data-testid="onhand-on-order">
            {typeof a.onOrder === "string" ? (
              <Qty value={a.onOrder} unit={unit} />
            ) : (
              t("inventory.availability.onOrderNone")
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function AtsUnknown() {
  const t = useT();
  return (
    <p className="d-stock-pad" data-testid="onhand-ats-unknown">
      {t("inventory.availability.ats")}: <Unknown />
    </p>
  );
}

function Figures({ onHand }: Readonly<{ onHand: OnHand }>) {
  const t = useT();
  const unit = onHand.stockingUnit;
  // The contract requires `availability`; an older server may not send it yet.
  const a = onHand.availability as Availability | undefined;
  const store: Line[] = [
    {
      id: "physical",
      label: "inventory.onHand.physical",
      hint: "inventory.availability.hint.physical",
      value: onHand.quantity,
    },
    {
      id: "sellable",
      label: "inventory.availability.sellableAll",
      hint: "inventory.availability.hint.sellableAll",
      value: onHand.sellableQuantity,
    },
  ];
  return (
    <>
      <p className="d-muted d-stock-pad">{t("inventory.availability.note")}</p>
      <Group title="inventory.availability.group.store" lines={store} unit={unit} />
      {a ? <AvailabilityGroups a={a} unit={unit} /> : <AtsUnknown />}
    </>
  );
}

function AvailabilityGroups({
  a,
  unit,
}: Readonly<{ a: Availability; unit: string | null | undefined }>) {
  const t = useT();
  const ats: Line[] = [
    {
      id: "primary-sellable",
      label: "inventory.availability.primarySellable",
      hint: "inventory.availability.hint.primarySellable",
      value: a.primarySellable,
    },
    {
      id: "expired",
      label: "inventory.availability.expired",
      hint: "inventory.availability.hint.expired",
      value: a.expiredTrackedSellable,
    },
    {
      id: "reserved",
      label: "inventory.availability.reserved",
      hint: "inventory.availability.hint.reserved",
      value: a.activeReserved,
    },
    {
      id: "safety",
      label: "inventory.availability.safety",
      hint: "inventory.availability.hint.safety",
      value: a.safetyProtection,
    },
    { id: "ats", label: "inventory.availability.ats", value: a.availableToSell, total: true },
  ];
  const outside: Line[] = [
    {
      id: "in-transit-inbound",
      label: "inventory.availability.inTransitInbound",
      hint: "inventory.availability.hint.inTransitInbound",
      value: a.inTransitInbound,
    },
    {
      id: "in-transit-outbound",
      label: "inventory.availability.inTransitOutbound",
      hint: "inventory.availability.hint.inTransitOutbound",
      value: a.inTransitOutbound,
    },
  ];
  return (
    <>
      {isNegative(a.availableToSell) ? (
        <div className="d-stock-pad">
          <Note tone="warn">{t("inventory.availability.negative")}</Note>
        </div>
      ) : null}
      <Group title="inventory.availability.group.ats" lines={ats} unit={unit} />
      <Group title="inventory.availability.group.outside" lines={outside} unit={unit} />
      <OnOrder a={a} unit={unit} />
    </>
  );
}

function QuantitiesPanel({
  c,
  read,
  locale,
  timeZone,
}: Readonly<{
  c: StockCopy;
  read: ReadState<OnHand>;
  locale: Locale;
  timeZone: string | null | undefined;
}>) {
  const t = useT();
  const asOf = (read.data?.availability as Availability | undefined)?.asOf;
  let body: React.JSX.Element;
  if (read.isLoading) body = <Loading c={c} height={120} />;
  // With no answer the on-hand panel above carries the error and its retry.
  else if (read.data) body = <Figures onHand={read.data} />;
  else body = <AtsUnknown />;
  const label = asOf ? asOfLabel(asOf, locale, timeZone) : undefined;
  const aside = label
    ? `${c.asOfAt(label.text)}${label.storeZone ? "" : ` (${c.yourTimeZone})`}`
    : undefined;
  return (
    <Panel id="d-onhand-qty-h" title={t("inventory.availability.title")} aside={aside}>
      {body}
    </Panel>
  );
}

// --- Tracking identities ------------------------------------------------------------------

function TrackingTable({
  rows,
  storeId,
  trackingLink,
}: Readonly<{ rows: readonly TrackingIdentity[]; storeId: string; trackingLink: boolean }>) {
  const t = useT();
  return (
    <table className="d-table">
      <caption className="d-sr">{t("inventory.tracking.caption")}</caption>
      <thead>
        <tr>
          <th scope="col">{t("inventory.tracking.col.kind")}</th>
          <th scope="col">{t("inventory.tracking.col.code")}</th>
          <th scope="col">{t("inventory.tracking.col.expiry")}</th>
          <th scope="col" className="d-hide-sm">
            {t("inventory.tracking.col.manufactured")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((id) => (
          <tr key={id.id}>
            <td>{t(trackingKindKey(id.kind))}</td>
            <th scope="row">
              {/* The batch or serial detail stays on the classic console (RT-455). */}
              {trackingLink ? (
                <Link to={`/tracking/identities/${id.id}?store=${storeId}`}>
                  <Mono value={id.code} />
                </Link>
              ) : (
                <Mono value={id.code} />
              )}
            </th>
            <td>{id.expiryDate ? <Mono value={id.expiryDate} /> : t("inventory.value.none")}</td>
            <td className="d-hide-sm">
              {id.manufacturedOn ? <Mono value={id.manufacturedOn} /> : t("inventory.value.none")}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TrackingBody({
  c,
  list,
  storeId,
  trackingLink,
}: Readonly<{
  c: StockCopy;
  list: PagedState<TrackingIdentity>;
  storeId: string;
  trackingLink: boolean;
}>) {
  const t = useT();
  if (list.isLoading) return <Loading c={c} height={80} />;
  const failure = list.error ?? (list.rows.length === 0 ? list.inlineError : undefined);
  if (failure) {
    return (
      <div className="d-stock-pad">
        <CountReadError
          error={failure}
          keys={TRACKING_KEYS}
          retry={list.retry}
          retryLabel={c.retry}
        />
      </div>
    );
  }
  if (list.rows.length === 0 && !list.hasMore) {
    return <p className="d-muted d-stock-pad">{t("inventory.tracking.empty")}</p>;
  }
  return (
    <>
      <TrackingTable rows={list.rows} storeId={storeId} trackingLink={trackingLink} />
      {list.inlineError ? (
        <div className="d-stock-pad">
          <CountReadError
            error={list.inlineError}
            keys={TRACKING_KEYS}
            retry={list.retry}
            retryLabel={c.retry}
          />
        </div>
      ) : null}
      <LoadMore c={c} list={list} label={t("inventory.tracking.loadMore")} />
    </>
  );
}

function TrackingPanel({
  c,
  target,
  trackingLink,
}: Readonly<{ c: StockCopy; target: ProductTarget; trackingLink: boolean }>) {
  const t = useT();
  const list = useTrackingIdentities(target);
  // The API's refusal (403 / non-disclosing 404) means: not for this caller. Omit.
  if (list.error && isHiddenSection(list.error.kind)) return null;
  return (
    <Panel id="d-onhand-tracking-h" title={t("inventory.tracking.title")}>
      <TrackingBody c={c} list={list} storeId={target.storeId} trackingLink={trackingLink} />
    </Panel>
  );
}

// --- Page ---------------------------------------------------------------------------------

function Facts({ c, read }: Readonly<{ c: StockCopy; read: ReadState<OnHand> }>) {
  const t = useT();
  // None while loading, failed or stale: an unknown balance is never drawn as a number.
  if (!read.data || read.inlineError) return null;
  const unit = read.data.stockingUnit;
  return (
    <section aria-label={c.onHandFacts}>
      <dl className="d-stock-meta">
        <div>
          <dt>{t("inventory.onHand.physical")}</dt>
          <dd data-testid="onhand-fact-physical">
            <Qty value={read.data.quantity} unit={unit} />
          </dd>
        </div>
        <div>
          <dt>{t("inventory.onHand.sellable")}</dt>
          <dd data-testid="onhand-fact-sellable">
            <Qty value={read.data.sellableQuantity} unit={unit} />
          </dd>
        </div>
      </dl>
    </section>
  );
}

function Insight({ read }: Readonly<{ read: ReadState<OnHand> }>) {
  const t = useT();
  const kind = insightOf(read);
  if (!kind) return null;
  return (
    <Note>
      {t(
        kind === "allSellable"
          ? "inventory.insight.allSellable"
          : "inventory.insight.otherStatuses",
      )}
    </Note>
  );
}

/** The product's name; its short ref alone while the name loads, so "Unnamed" is never a guess. */
function ProductTitle({
  c,
  name,
  productId,
  pending,
}: Readonly<{ c: StockCopy; name: string | undefined; productId: string; pending: boolean }>) {
  if (name !== undefined) return <bdi dir="auto">{name}</bdi>;
  if (pending) return <Mono value={shortRef(productId)} />;
  return (
    <>
      {c.unnamedProduct} <Mono value={shortRef(productId)} />
    </>
  );
}

export interface ProductPageProps {
  c: StockCopy;
  storeId: string;
  productId: string;
  storeName: string;
  timeZone: string | null | undefined;
  allowed: ReadonlySet<string>;
  locale: Locale;
}

export function OnHandProduct(p: Readonly<ProductPageProps>): React.JSX.Element {
  const t = useT();
  const { c, storeId, productId } = p;
  const session = useOverviewSession();
  const scope: InventoryScope = session;
  const target: ProductTarget = { scope, storeId, productId };
  const read = useOnHand(target);
  const name = useProductNames(scope, [productId]).get(productId);
  const namePending =
    useIsFetching({ queryKey: ["count-products", scope.tenantId, "name", productId] }) > 0;
  const other = session.activeStoreId !== null && session.activeStoreId !== storeId;
  return (
    <>
      <div className="d-onhand-head">
        <Link className="d-btn d-btn--text d-btn--sm" to={`/next/stock/onhand/${storeId}`}>
          <Ic name="arrow" size="sm" className="d-count-backic" />
          {t("inventory.product.back")}
        </Link>
        <h2 className="d-onhand-title">
          <ProductTitle c={c} name={name} productId={productId} pending={namePending} />
        </h2>
        <p className="d-muted">
          <bdi>{p.storeName}</bdi>
        </p>
        <Facts c={c} read={read} />
        {/* Status moves stay on the classic console. */}
        {p.allowed.has("/inventory") && canMoveStock(session.role) ? (
          <Link
            className="d-btn d-btn--text d-btn--sm"
            to={`/inventory/stores/${storeId}/products/${productId}`}
          >
            {c.moveClassic}
          </Link>
        ) : null}
      </div>
      {other ? <Note tone="warn">{c.otherStoreNote}</Note> : null}
      <Insight read={read} />
      <OnHandPanel
        c={c}
        read={read}
        storeId={storeId}
        showSystem={canSeeSystemDetail(session.role)}
      />
      <QuantitiesPanel c={c} read={read} locale={p.locale} timeZone={p.timeZone} />
      {canReadTracking(session.role) ? (
        <TrackingPanel c={c} target={target} trackingLink={p.allowed.has("/tracking")} />
      ) : null}
    </>
  );
}
