import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useLocale, useT } from "@/i18n";
import type { ReorderExplanation } from "@/lib/reorder-suggestions-queries";
import { coverWordKey } from "@/lib/reorderSuggestionsLogic";
import { causeKey, isTrusted, movementKey, reasonKey } from "@/lib/stockWhyLogic";
import { useReorderExplanation } from "@/stock-core/useReorderExplanation";
import { Sheet } from "../panel/Sheet";
import { dateTimeYearLabel, fmtInt, shortDate } from "../today/format";
import { Button, Note } from "../ui";
import { LoadingPanel } from "../workspace";
import { useStockCopy } from "./copy";
import { CountReadError } from "./countParts";
import { Qty } from "./quantity";

/**
 * RTV-54 "Why this number?": one product at one store, over the server's explanation
 * (`consoleGetReorderExplanation`). Whether the stock figure can be trusted comes first, then the
 * figures, what the records show and the movements behind them. Read-only: it orders, counts and
 * corrects nothing. Every figure is the server's and nothing is computed here: an untrusted figure
 * never gets days of cover, a null is a word, and the causes are never called proven.
 */
/** The contract's window: 28 complete store days (`reorder-suggestions.yaml`). */
const FULL_WINDOW_DAYS = 28;

const READ_KEYS = { failed: "stockWhy.error.failed", notFound: "stockWhy.error.notFound" } as const;

/** The product at the store that a "Why?" button asks about. */
export interface WhyTarget {
  storeId: string;
  storeName: string;
  productId: string;
  productName: string;
}

export function WhyButton({
  target,
  onOpen,
}: Readonly<{ target: WhyTarget; onOpen: (target: WhyTarget) => void }>): React.JSX.Element {
  const t = useT();
  return (
    <Button
      size="sm"
      aria-haspopup="dialog"
      aria-label={t("stockWhy.openFor", { product: target.productName, store: target.storeName })}
      onClick={() => onOpen(target)}
    >
      {t("stockWhy.open")}
    </Button>
  );
}

/**
 * RTV-61 a list whose stock figures the business's sales do not lower: said once above the rows,
 * because every item sold since its last count is unreliable for that one reason.
 */
export function SalesOffNote({
  salesLowerStock,
  body = "stockWhy.salesOff.list",
}: Readonly<{
  salesLowerStock: boolean;
  body?: "stockWhy.salesOff.list" | "stockWhy.salesOff.low";
}>): React.JSX.Element | null {
  const t = useT();
  if (salesLowerStock) return null;
  return (
    <div className="d-stock-pad">
      <Note kind="warn" title={t("stockWhy.salesOff")}>
        <p>{t(body)}</p>
      </Note>
    </div>
  );
}

function When({ at, locale }: Readonly<{ at: string; locale: Locale }>): React.JSX.Element {
  return <bdi className="d-tnum">{dateTimeYearLabel(at, locale)}</bdi>;
}

type PartProps = Readonly<{ e: ReorderExplanation; locale: Locale }>;

function Trust({ e, locale }: PartProps): React.JSX.Element {
  const t = useT();
  const { trust } = e;
  const trusted = isTrusted(trust);
  const sayOff = !trust.salesLowerStock && trust.reason !== "sales_do_not_lower_stock";
  return (
    <Note
      kind={trusted ? "info" : "warn"}
      title={t(trusted ? "stockWhy.trusted.title" : "stockWhy.untrusted.title")}
    >
      <p>
        {trusted && trust.lastCountedAt !== null
          ? t.rich("stockWhy.trusted.body", {
              at: <When at={trust.lastCountedAt} locale={locale} />,
            })
          : trusted
            ? null
            : t(reasonKey(trust))}
      </p>
      {sayOff ? <p>{t("stockWhy.salesOff")}</p> : null}
    </Note>
  );
}

function Cover({ e }: Readonly<{ e: ReorderExplanation }>): React.JSX.Element {
  const t = useT();
  const word = coverWordKey(e);
  if (word) return <span className="d-muted">{t(word)}</span>;
  return <Qty value={e.daysOfCover} />;
}

function Delivery({ e, locale }: PartProps): React.JSX.Element {
  const t = useT();
  const last = e.lastDelivery;
  if (last === null) return <span className="d-muted">{t("stockWhy.lastDelivery.none")}</span>;
  const key =
    last.source === "transfer"
      ? "stockWhy.lastDelivery.transfer"
      : "stockWhy.lastDelivery.supplier";
  return (
    <>
      {t.rich(key, {
        qty: <Qty value={last.quantity} unit={e.stockingUnit} />,
        at: <When at={last.at} locale={locale} />,
      })}
    </>
  );
}

/** With no complete day of sales the period is empty, so its 0 says nothing about the product. */
function Sold({ e }: Readonly<{ e: ReorderExplanation }>): React.JSX.Element {
  const t = useT();
  if (e.coveredDays === 0) return <span className="d-muted">{t("reorder.history.none")}</span>;
  return (
    <>
      <Qty value={e.unitsSold} unit={e.stockingUnit} />
      {e.coveredDays < FULL_WINDOW_DAYS ? (
        <span className="d-muted"> {t("reorder.history.short", { count: e.coveredDays })}</span>
      ) : null}
    </>
  );
}

function Facts({ e, locale }: PartProps): React.JSX.Element {
  const t = useT();
  const counted = e.trust.lastCountedAt;
  return (
    <dl className="d-kv">
      <dt>{t("stockWhy.store")}</dt>
      <dd>
        <bdi>{e.storeName}</bdi>
      </dd>
      <dt>{t("stockWhy.onHand")}</dt>
      <dd>
        <Qty value={e.sellableOnHand} unit={e.stockingUnit} />
      </dd>
      <dt>{t("stockWhy.cover")}</dt>
      <dd>
        <Cover e={e} />
      </dd>
      <dt>{t("stockWhy.sold")}</dt>
      <dd>
        <Sold e={e} />
      </dd>
      <dt>{t("stockWhy.velocity")}</dt>
      <dd>
        {/* No complete day of sales: the server's 0 is not a measured pace, so it reads Unknown. */}
        <Qty value={e.coveredDays === 0 ? null : e.velocityPerDay} />
      </dd>
      {e.paceChange ? (
        <>
          <dt>{t("stockWhy.pace.last7")}</dt>
          <dd>
            <Qty value={e.paceChange.last7Days.velocityPerDay} />
          </dd>
          <dt>{t("stockWhy.pace.previous21")}</dt>
          <dd>
            <Qty value={e.paceChange.previous21Days.velocityPerDay} />
          </dd>
        </>
      ) : null}
      <dt>{t("stockWhy.inbound")}</dt>
      <dd>
        <Qty value={e.inboundInTransit} unit={e.stockingUnit} />
      </dd>
      <dt>{t("stockWhy.lastDelivery")}</dt>
      <dd>
        <Delivery e={e} locale={locale} />
      </dd>
      <dt>{t("stockWhy.lastCounted")}</dt>
      <dd>
        {counted === null ? t("stockWhy.lastCounted.never") : <When at={counted} locale={locale} />}
      </dd>
      <dt>{t("stockWhy.asked")}</dt>
      <dd>{fmtInt(e.askedButUnavailable.events)}</dd>
    </dl>
  );
}

function Causes({ e, locale }: PartProps): React.JSX.Element {
  const t = useT();
  const known = e.causes.flatMap(({ code, quantity }) => {
    const key = causeKey(code);
    return key ? [{ code, key, quantity }] : [];
  });
  return (
    <section>
      <h3 className="d-h3">{t("stockWhy.causes")}</h3>
      {known.length > 0 ? (
        <ul className="d-lines">
          {known.map(({ code, key, quantity }) => (
            <li key={code}>
              <span>{t.rich(key, { qty: <Qty value={quantity} unit={e.stockingUnit} /> })}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="d-muted">{t("stockWhy.causes.none")}</p>
      )}
      {e.velocityMayUnderstate ? <p>{t("reorder.flag.understate")}</p> : null}
      {e.unitMismatchLines > 0 ? (
        <p>{t("reorder.flag.unitMismatch", { count: e.unitMismatchLines })}</p>
      ) : null}
      <p className="d-muted">
        {t.rich("stockWhy.causes.note", {
          from: <bdi className="d-tnum">{shortDate(e.window.from, locale)}</bdi>,
          to: <bdi className="d-tnum">{shortDate(e.window.to, locale)}</bdi>,
        })}
      </p>
    </section>
  );
}

function Movements({ e }: Readonly<{ e: ReorderExplanation }>): React.JSX.Element {
  const t = useT();
  return (
    <section>
      <h3 className="d-h3">{t("stockWhy.movements")}</h3>
      {e.movements.length > 0 ? (
        <ul className="d-lines">
          {e.movements.map((m) => (
            <li key={m.kind}>
              <span>{t(movementKey(m.kind))}</span>
              <span className="d-muted">{t("stockWhy.movements.count", { count: m.count })}</span>
              <span>
                <Qty value={m.quantity} unit={e.stockingUnit} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="d-muted">{t("stockWhy.movements.none")}</p>
      )}
    </section>
  );
}

function Body({ target }: Readonly<{ target: WhyTarget }>): React.JSX.Element {
  const t = useT();
  const c = useStockCopy();
  const locale = useLocale();
  const session = useOverviewSession();
  const read = useReorderExplanation({
    scope: session,
    storeId: target.storeId,
    productId: target.productId,
  });
  if (read.isLoading) return <LoadingPanel label={t("stockWhy.loading")} height={260} />;
  const failure = read.error ?? read.inlineError;
  const e = read.data;
  return (
    <>
      {failure ? (
        <CountReadError error={failure} keys={READ_KEYS} retry={read.retry} retryLabel={c.retry} />
      ) : null}
      {e ? (
        <>
          <Trust e={e} locale={locale} />
          <section>
            <h3 className="d-h3">{t("stockWhy.facts")}</h3>
            <Facts e={e} locale={locale} />
          </section>
          {/* No complete day: the period is empty, so it shows neither causes nor movements. */}
          {e.coveredDays > 0 ? (
            <>
              <Causes e={e} locale={locale} />
              <Movements e={e} />
            </>
          ) : null}
          <p className="d-muted">
            {t.rich("stockWhy.asOf", { at: <When at={e.asOf} locale={locale} /> })}{" "}
            {t("reorder.notice.received")}
          </p>
        </>
      ) : null}
    </>
  );
}

export function StockWhyPanel({
  target,
  onClose,
}: Readonly<{ target: WhyTarget; onClose: () => void }>): React.JSX.Element {
  const t = useT();
  return (
    <Sheet
      title={t("stockWhy.title")}
      productName={target.productName}
      closeLabel={t("stockWhy.close")}
      onClose={onClose}
      footer={null}
    >
      <Body target={target} />
    </Sheet>
  );
}
