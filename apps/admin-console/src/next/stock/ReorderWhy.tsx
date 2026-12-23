import { type Locale, type MessageKey, useT } from "@/i18n";
import type { ReorderExplanation } from "@/lib/reorder-suggestions-queries";
import { type WhyTarget, causeKeys, kindKey, listHasCover, reasonKey } from "@/lib/reorderExplanationLogic";
import type { InventoryScope } from "@/stock-core/inventoryRead";
import { useReorderExplanation } from "@/stock-core/useReorderSuggestions";
import { Sheet } from "../panel/Sheet";
import { dateTimeYearLabel, fmtInt, shortDate } from "../today/format";
import { Note, Pill } from "../ui";
import type { StockCopy } from "./copy";
import { CountReadError } from "./countParts";
import { Loading } from "./parts";
import { Qty } from "./reorderParts";

/**
 * RTV-54 "Why is it running out?" for one product at one store (`consoleGetReorderExplanation`):
 * first whether its recorded stock can be trusted and why not, then the figures and what may explain
 * the shortage. Read only. Every figure and every verdict is the server's; the days of cover are
 * shown only when the server trusts the stock, and a cause is worded as a possibility.
 */
const READ_KEYS = {
  failed: "reorder.why.error.failed",
  notFound: "reorder.why.error.notFound",
} as const;

/** Whether the figure can be relied on, said first because everything after it rests on it. */
function Trust({ why }: Readonly<{ why: ReorderExplanation }>): React.JSX.Element {
  const t = useT();
  if (why.stock.trust === "trusted") {
    return (
      <div data-testid="why-trust">
        <Pill kind="ok">{t("reorder.why.trusted")}</Pill>
        <p>{t("reorder.why.trustedBody")}</p>
      </div>
    );
  }
  return (
    <div data-testid="why-trust">
      <Note kind="warn" title={t("reorder.why.notTrusted")}>
        <p>{t(reasonKey(why.stock.reason))}</p>
        {listHasCover(why.stock.reason) ? <p>{t("reorder.why.listNote")}</p> : null}
      </Note>
    </div>
  );
}

function coverText(why: ReorderExplanation): MessageKey | null {
  if (why.cover.state === "ok") return null;
  if (why.cover.state === "no_recent_sales") return "reorder.cover.noRecentSales";
  // Trusted stock without a cover: some sales are in another unit, so they are not in the pace.
  return why.stock.trust === "trusted" ? "reorder.why.coverUnits" : "reorder.why.coverNotJudged";
}

function Fact({
  label,
  children,
}: Readonly<{ label: MessageKey; children: React.ReactNode }>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <dt>{t(label)}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Figures({
  why,
  locale,
}: Readonly<{ why: ReorderExplanation; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const { stock, pace, stockingUnit: unit } = why;
  const word = coverText(why);
  return (
    <dl className="d-kv">
      <Fact label="reorder.why.recorded">
        <Qty value={stock.sellableOnHand} unit={unit} />
      </Fact>
      <Fact label="reorder.why.onTheWay">
        <Qty value={stock.inboundInTransit} unit={unit} />
      </Fact>
      <Fact label="reorder.why.lastCount">
        {stock.lastCountedAt === null ? (
          t("reorder.why.neverCounted")
        ) : (
          <bdi>{dateTimeYearLabel(stock.lastCountedAt, locale)}</bdi>
        )}
      </Fact>
      <Fact label="reorder.why.salesLower">
        {t(stock.salesLowerStock ? "reorder.why.yes" : "reorder.why.no")}
      </Fact>
      <Fact label="reorder.col.cover">
        {word ? t(word) : <Qty value={why.cover.daysOfCover} />}
      </Fact>
      <Fact label="reorder.col.velocity">
        <Qty value={pace.coveredDays === 0 ? null : pace.velocityPerDay} unit={unit} />
      </Fact>
    </dl>
  );
}

function Pace({ why }: Readonly<{ why: ReorderExplanation }>): React.JSX.Element | null {
  const t = useT();
  const { recent, earlier } = why.pace;
  if (!recent || !earlier) return null;
  const perDay = (value: string) => <Qty value={value} />;
  return (
    <p>
      {t.rich("reorder.why.pace", {
        recent: perDay(recent.perDay),
        earlier: perDay(earlier.perDay),
      })}
    </p>
  );
}

function Causes({ why }: Readonly<{ why: ReorderExplanation }>): React.JSX.Element {
  const t = useT();
  const keys = causeKeys(why.causes);
  const asked = why.askedButUnavailable;
  return (
    <section>
      <h3 className="d-h3">{t("reorder.why.causes")}</h3>
      {keys.length === 0 ? <p>{t("reorder.why.noCause")}</p> : null}
      <ul className="d-why-causes">
        {keys.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
      <Pace why={why} />
      {why.pace.unitMismatchLines > 0 ? (
        <p>{t("reorder.flag.unitMismatch", { count: why.pace.unitMismatchLines })}</p>
      ) : null}
      {asked.events > 0 ? (
        <p>
          {t("reorder.flag.asked", {
            events: fmtInt(asked.events),
            qty: fmtInt(asked.quantityRequested),
          })}
        </p>
      ) : null}
    </section>
  );
}

function Movements({
  why,
  locale,
}: Readonly<{ why: ReorderExplanation; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const { kinds, lastReceived, since } = why.movements;
  return (
    <section>
      <h3 className="d-h3">
        {t.rich("reorder.why.moved", { since: <bdi>{shortDate(since, locale)}</bdi> })}
      </h3>
      {kinds.length === 0 ? <p>{t("reorder.why.nothingMoved")}</p> : null}
      <ul className="d-lines">
        {kinds.map((k) => (
          <li key={k.kind}>
            <span>{t(kindKey(k.kind))}</span>
            <span />
            <span>
              <Qty value={k.quantity} unit={why.stockingUnit} />
            </span>
          </li>
        ))}
      </ul>
      <p>
        {lastReceived === null
          ? t("reorder.why.neverReceived")
          : t.rich("reorder.why.lastReceived", {
              kind: t(kindKey(lastReceived.kind)),
              qty: <Qty value={lastReceived.quantity} unit={why.stockingUnit} />,
              at: <bdi>{dateTimeYearLabel(lastReceived.at, locale)}</bdi>,
            })}
      </p>
    </section>
  );
}

export function ReorderWhy({
  c,
  locale,
  scope,
  target,
  name,
  onClose,
}: Readonly<{
  c: StockCopy;
  locale: Locale;
  scope: InventoryScope;
  target: WhyTarget;
  /** The product's name when the list already has it, until the read answers. */
  name: string | undefined;
  onClose: () => void;
}>): React.JSX.Element {
  const t = useT();
  const read = useReorderExplanation(scope, target);
  const why = read.data;
  const failure = read.error ?? read.inlineError;
  const label = why ? `${why.productName} · ${why.storeName}` : name;
  return (
    <Sheet
      title={t("reorder.why.title")}
      productName={label}
      closeLabel={t("reorder.why.close")}
      onClose={onClose}
      footer={null}
    >
      {failure ? (
        <CountReadError error={failure} keys={READ_KEYS} retry={read.retry} retryLabel={c.retry} />
      ) : null}
      {read.isLoading ? <Loading c={c} height={260} /> : null}
      {why ? (
        <>
          <Trust why={why} />
          <Figures why={why} locale={locale} />
          <Causes why={why} />
          <Movements why={why} locale={locale} />
          <p className="d-muted">
            {t.rich("reorder.context.asOf", {
              asOf: <bdi className="d-tnum">{dateTimeYearLabel(why.asOf, locale)}</bdi>,
            })}
            {" · "}
            {t("reorder.notice.received")}
          </p>
        </>
      ) : null}
    </Sheet>
  );
}
