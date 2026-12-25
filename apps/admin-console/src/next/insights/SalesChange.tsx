import type { Locale } from "@/i18n";
import type {
  CategoryChange,
  ChangeProducts,
  CurrencyChange,
  ProductChange,
  SalesChange,
  SalesChangeFailure,
  SalesChangePeriod,
} from "@/lib/sales-change-queries";
import { fmtQty } from "@/next/quantity";
import { isZeroAmount, percentOf } from "@/sales-core/storeLogic";
import { useSalesChange } from "@/sales-core/useSalesChange";
import { Fragment, type ReactNode, createContext, useContext, useId, useState } from "react";
import { Amt } from "../sales/parts";
import { ScrollRegion } from "../table";
import { fmtInt, shortDate } from "../today/format";
import { Segmented } from "../ui";
import { LoadingPanel } from "../workspace";
import type { InsightsCopy } from "./copy";
import { type SalesChangeCopy, salesChangeCopyFor } from "./salesChangeCopy";

/**
 * RTV-145 Insights › Sales by store: «why did this store's sales change?». One read on request, for
 * the picked store: the last 7 or 28 full store days against the same number before them. Every
 * figure, the difference and its two parts are the server's; this file only reads a served string's
 * sign to choose the words (AI-13). It names no cashier. Offered only where the report's own answer
 * says the read is switched on (`salesChangeAvailable`).
 */

type Direction = "up" | "down" | "flat";

/** The sign of a served decimal and its digits without it; nothing is converted to a number. */
function signed(value: string): { direction: Direction; size: string } {
  const size = value.startsWith("-") ? value.slice(1) : value;
  if (isZeroAmount(size)) return { direction: "flat", size };
  return { direction: size === value ? "up" : "down", size };
}

/** A sentence from the copy with its `{…}` slots filled by the served figures. */
function fill(template: string, values: Readonly<Record<string, ReactNode>>): ReactNode {
  return template.split(/\{(\w+)\}/).map((part, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed sentence never move.
    <Fragment key={i}>{i % 2 === 1 ? values[part] : part}</Fragment>
  ));
}

const SIGN: Record<Direction, string> = { up: "+", down: "−", flat: "" };

/** A served difference: `+12.00 EGP`, `−12.00 EGP`. */
function Delta({ value, code }: Readonly<{ value: string; code: string }>): React.JSX.Element {
  const s = signed(value);
  return (
    <bdi dir="ltr">
      {SIGN[s.direction]}
      <Amt value={s.size} code={code} />
    </bdi>
  );
}

function Money({ value, code }: Readonly<{ value: string | null; code: string }>) {
  return value === null ? <span aria-hidden="true">—</span> : <Amt value={value} code={code} />;
}

/** A count of receipts with their total under it. */
function Facts({
  facts,
  code,
}: Readonly<{ facts: { count: number; total: string }; code: string }>) {
  return (
    <>
      <span className="d-num">{fmtInt(facts.count)}</span>
      <div>
        <Amt value={facts.total} code={code} />
      </div>
    </>
  );
}

function Headline({
  copy,
  currency,
  days,
}: Readonly<{ copy: SalesChangeCopy; currency: CurrencyChange; days: string }>) {
  const code = currency.currencyCode;
  const change = signed(currency.change);
  const ratio = percentOf(currency.changeRatio);
  const templates = { up: copy.headlineUp, down: copy.headlineDown, flat: copy.headlineFlat };
  return (
    <p className="d-ins-total">
      {fill(templates[change.direction], {
        current: <Amt value={currency.current.total} code={code} />,
        previous: <Amt value={currency.previous.total} code={code} />,
        difference: <Amt value={change.size} code={code} />,
        percent: ratio ? (
          <>
            {" "}
            <bdi dir="ltr">{`(${ratio.digits}%)`}</bdi>
          </>
        ) : null,
        days,
      })}
    </p>
  );
}

/** What each part did to sales, or why the difference is not split. */
function Verdict({
  copy,
  currency,
}: Readonly<{ copy: SalesChangeCopy; currency: CurrencyChange }>): React.JSX.Element {
  const code = currency.currencyCode;
  if (currency.verdict !== "explained" || currency.split === null) {
    const words = {
      no_sales_in_a_period: copy.noSales,
      too_few_receipts: copy.tooFew,
      no_notable_change: copy.noNotable,
      explained: copy.noNotable,
    };
    return <p>{words[currency.verdict]}</p>;
  }
  const clause = (templates: SalesChangeCopy["splitReceipts"], value: string) => {
    const part = signed(value);
    return fill(templates[part.direction], { value: <Amt value={part.size} code={code} /> });
  };
  return (
    <p>
      {clause(copy.splitReceipts, currency.split.receiptsPart)}
      {copy.splitJoin}
      {clause(copy.splitBasket, currency.split.basketPart)}
      {copy.splitEnd}
    </p>
  );
}

/**
 * With one currency the tables sit directly under the panel's heading. With more, each currency has
 * its own heading, and its tables are one level down and named with the currency.
 */
const CurrencyBlock = createContext<string | null>(null);

function Table({
  title,
  head,
  children,
}: Readonly<{ title: string; head: readonly string[]; children: ReactNode }>) {
  const id = useId();
  const code = useContext(CurrencyBlock);
  const Heading = code ? "h4" : "h3";
  const name = code ? `${title} (${code})` : title;
  return (
    <>
      <Heading id={id} className="d-ins-subhead">
        {name}
      </Heading>
      <ScrollRegion caption={name}>
        <table className="d-table d-ins-table" aria-labelledby={id}>
          <thead>
            <tr>
              {head.map((label, i) => (
                <th key={label} scope="col" className={i === 0 ? undefined : "r"}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </ScrollRegion>
    </>
  );
}

function Row({ name, children }: Readonly<{ name: ReactNode; children: ReactNode }>) {
  return (
    <tr>
      <th scope="row">{name}</th>
      {children}
    </tr>
  );
}

const Cell = ({ children }: Readonly<{ children: ReactNode }>) => <td className="r">{children}</td>;

function Summary({
  copy,
  currency,
  days,
}: Readonly<{ copy: SalesChangeCopy; currency: CurrencyChange; days: string }>) {
  const code = currency.currencyCode;
  const { current, previous } = currency;
  const extra = [
    [copy.voided, currency.voided],
    [copy.returns, currency.returns],
    [copy.legacyRefunds, currency.legacyRefunds],
  ] as const;
  return (
    <Table
      title={copy.summary}
      head={[copy.measure, copy.thisPeriod(days), copy.beforePeriod(days)]}
    >
      <Row name={copy.receipts}>
        <Cell>
          <span className="d-num">{fmtInt(current.count)}</span>
        </Cell>
        <Cell>
          <span className="d-num">{fmtInt(previous.count)}</span>
        </Cell>
      </Row>
      <Row name={copy.average}>
        <Cell>
          <Money value={current.averageSale} code={code} />
        </Cell>
        <Cell>
          <Money value={previous.averageSale} code={code} />
        </Cell>
      </Row>
      <Row name={copy.total}>
        <Cell>
          <Amt value={current.total} code={code} />
        </Cell>
        <Cell>
          <Amt value={previous.total} code={code} />
        </Cell>
      </Row>
      {extra
        .filter(([, both]) => both.current.count > 0 || both.previous.count > 0)
        .map(([name, both]) => (
          <Row key={name} name={name}>
            <Cell>
              <Facts facts={both.current} code={code} />
            </Cell>
            <Cell>
              <Facts facts={both.previous} code={code} />
            </Cell>
          </Row>
        ))}
    </Table>
  );
}

function Days({
  copy,
  currency,
  days,
  locale,
}: Readonly<{ copy: SalesChangeCopy; currency: CurrencyChange; days: string; locale: Locale }>) {
  const code = currency.currencyCode;
  return (
    <Table
      title={copy.byDay}
      head={[copy.day, copy.thisPeriod(days), copy.earlierDay, copy.difference]}
    >
      {currency.days.map((d) => (
        <Row key={d.date} name={<bdi className="d-tnum">{shortDate(d.date, locale)}</bdi>}>
          <Cell>
            <Facts facts={d.current} code={code} />
          </Cell>
          <Cell>
            <bdi className="d-tnum d-muted">{shortDate(d.previousDate, locale)}</bdi>
            <div>
              <Facts facts={d.previous} code={code} />
            </div>
          </Cell>
          <Cell>
            <Delta value={d.change} code={code} />
          </Cell>
        </Row>
      ))}
    </Table>
  );
}

/** Quantity and average price are served only when one unit covers both periods. */
function ProductRow({
  copy,
  row,
  code,
}: Readonly<{ copy: SalesChangeCopy; row: ProductChange; code: string }>) {
  const q = row.quantities;
  const none = <span aria-hidden="true">—</span>;
  return (
    <Row name={<bdi>{row.name}</bdi>}>
      <Cell>
        <Amt value={row.currentAmount} code={code} />
      </Cell>
      <Cell>
        <Amt value={row.previousAmount} code={code} />
      </Cell>
      <Cell>
        <Delta value={row.change} code={code} />
      </Cell>
      <Cell>
        {q ? (
          <>
            {/* Two runs, so each reading direction meets «now» first, as the header says. */}
            <bdi className="d-num">{fmtQty(q.currentQuantity)}</bdi>
            {" / "}
            <bdi className="d-num">{fmtQty(q.previousQuantity)}</bdi>{" "}
            <bdi>{q.unit === "unit" ? copy.unit : q.unit}</bdi>
          </>
        ) : (
          none
        )}
      </Cell>
      <Cell>
        {q ? (
          <>
            <Money value={q.currentAveragePrice} code={code} />
            {" / "}
            <Money value={q.previousAveragePrice} code={code} />
          </>
        ) : (
          none
        )}
      </Cell>
    </Row>
  );
}

/** The fell and rose tables of one kind; a side with nothing in it is left out. */
function Movers<R>({
  lists,
  head,
  row,
}: Readonly<{
  lists: ReadonlyArray<readonly [string, readonly R[]]>;
  head: readonly string[];
  row: (item: R) => ReactNode;
}>) {
  return lists
    .filter(([, rows]) => rows.length > 0)
    .map(([title, rows]) => (
      <Table key={title} title={title} head={head}>
        {rows.map(row)}
      </Table>
    ));
}

function Products({
  copy,
  products,
  code,
  days,
}: Readonly<{ copy: SalesChangeCopy; products: ChangeProducts; code: string; days: string }>) {
  const head = [
    copy.product,
    copy.thisPeriod(days),
    copy.beforePeriod(days),
    copy.difference,
    copy.quantity,
    copy.averagePrice,
  ];
  const rest = [
    [copy.otherProducts, products.otherProducts.change],
    [copy.withoutProduct, products.withoutProduct.change],
    [copy.notInLines, products.notInLines],
  ] as const;
  return (
    <>
      <Movers
        lists={[
          [copy.productsFell, products.fell],
          [copy.productsRose, products.rose],
        ]}
        head={head}
        row={(row) => <ProductRow key={row.productRef} copy={copy} row={row} code={code} />}
      />
      <dl className="d-ins-dl">
        {rest
          .filter(([, value]) => signed(value).direction !== "flat")
          .map(([term, value]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>
                <Delta value={value} code={code} />
              </dd>
            </div>
          ))}
      </dl>
    </>
  );
}

function Categories({
  copy,
  fell,
  rose,
  code,
  days,
}: Readonly<{
  copy: SalesChangeCopy;
  fell: readonly CategoryChange[];
  rose: readonly CategoryChange[];
  code: string;
  days: string;
}>) {
  const head = [copy.category, copy.thisPeriod(days), copy.beforePeriod(days), copy.difference];
  return (
    <Movers
      lists={[
        [copy.categoriesFell, fell],
        [copy.categoriesRose, rose],
      ]}
      head={head}
      row={(row) => (
        <Row key={row.categoryRef ?? ""} name={<bdi>{row.name ?? copy.noCategory}</bdi>}>
          <Cell>
            <Amt value={row.currentAmount} code={code} />
          </Cell>
          <Cell>
            <Amt value={row.previousAmount} code={code} />
          </Cell>
          <Cell>
            <Delta value={row.change} code={code} />
          </Cell>
        </Row>
      )}
    />
  );
}

function Currency({
  copy,
  currency,
  days,
  locale,
  headed,
}: Readonly<{
  copy: SalesChangeCopy;
  currency: CurrencyChange;
  days: string;
  locale: Locale;
  /** More than one currency: each block says which it is; they are never added. */
  headed: boolean;
}>) {
  const code = currency.currencyCode;
  return (
    <CurrencyBlock.Provider value={headed ? code : null}>
      {headed ? <h3>{copy.currencyHeading(code)}</h3> : null}
      <Headline copy={copy} currency={currency} days={days} />
      <Verdict copy={copy} currency={currency} />
      <Summary copy={copy} currency={currency} days={days} />
      <Products copy={copy} products={currency.products} code={code} days={days} />
      <Categories
        copy={copy}
        fell={currency.categories.fell}
        rose={currency.categories.rose}
        code={code}
        days={days}
      />
      <Days copy={copy} currency={currency} days={days} locale={locale} />
    </CurrencyBlock.Provider>
  );
}

function Answer({
  copy,
  report,
  locale,
}: Readonly<{ copy: SalesChangeCopy; report: SalesChange; locale: Locale }>) {
  const days = copy.days(report.periodDays);
  const date = (value: string) => <bdi className="d-tnum">{shortDate(value, locale)}</bdi>;
  const body = () => {
    if (!report.comparable) {
      return (
        <p>
          {copy.shortHistory}
          {report.periodDays === 28 ? ` ${copy.tryShorter}` : null}
        </p>
      );
    }
    if (report.currencies.length === 0) return <p>{copy.noSalesAtAll}</p>;
    return report.currencies.map((currency) => (
      <Currency
        key={currency.currencyCode}
        copy={copy}
        currency={currency}
        days={days}
        locale={locale}
        headed={report.currencies.length > 1}
      />
    ));
  };
  return (
    <>
      <p className="d-muted">
        {fill(copy.ranges, {
          from: date(report.period.from),
          to: date(report.period.to),
          previousFrom: date(report.previous.from),
          previousTo: date(report.previous.to),
        })}
      </p>
      {report.tillNotHeardFrom ? <p role="note">{copy.till}</p> : null}
      {body()}
      <p className="d-muted">{copy.limits}</p>
    </>
  );
}

function Refusal({
  c,
  copy,
  failure,
  retry,
}: Readonly<{
  c: InsightsCopy;
  copy: SalesChangeCopy;
  failure: SalesChangeFailure;
  retry: () => void;
}>) {
  if (failure.kind === "not-found") return <p>{copy.unavailable}</p>;
  const limited = failure.kind === "rate-limited";
  return (
    <div role="alert">
      <p>{limited ? c.rateLimitedBody : c.failed}</p>
      {!limited && failure.requestId ? (
        <p className="d-muted">
          {c.requestId}: <bdi className="d-mono">{failure.requestId}</bdi>
        </p>
      ) : null}
      {limited || failure.retryable ? (
        <button type="button" className="d-btn d-btn--quiet" onClick={retry}>
          {c.retry}
        </button>
      ) : null}
    </div>
  );
}

/** The panel for one store. Nothing is read until the member asks. Key it by the store. */
export function SalesChangePanel({
  c,
  tenantId,
  storeId,
  storeName,
  locale,
}: Readonly<{
  c: InsightsCopy;
  tenantId: string | null;
  storeId: string;
  storeName: string;
  locale: Locale;
}>): React.JSX.Element {
  const copy = salesChangeCopyFor(locale);
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState<SalesChangePeriod>("7");
  const read = useSalesChange(tenantId, open ? storeId : null, period);
  const body = () => {
    if (read.error) {
      return <Refusal c={c} copy={copy} failure={read.error} retry={read.retry} />;
    }
    if (!read.report) return <LoadingPanel label={copy.loading} height={160} />;
    return <Answer copy={copy} report={read.report} locale={locale} />;
  };
  return (
    <section className="d-panel" aria-labelledby={`${ids}-h`}>
      <div className="d-panel__h">
        <h2 id={`${ids}-h`}>
          {copy.title} <bdi>{storeName}</bdi>
        </h2>
      </div>
      <div className="d-ins-daybody">
        <p className="d-muted">{copy.intro}</p>
        <button
          type="button"
          className="d-btn d-btn--quiet"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? copy.close : copy.open}
        </button>
        {open ? (
          <>
            <Segmented<SalesChangePeriod>
              label={copy.periodLabel}
              value={period}
              options={[
                { value: "7", label: copy.days(7) },
                { value: "28", label: copy.days(28) },
              ]}
              onChange={setPeriod}
            />
            {/* Announces only that the answer arrived, not every table in it. */}
            <p className="d-sr" aria-live="polite">
              {read.report ? copy.ready : ""}
            </p>
            <div className="d-ins-change">{body()}</div>
          </>
        ) : null}
      </div>
    </section>
  );
}
