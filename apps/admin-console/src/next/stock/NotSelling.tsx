/**
 * RTV-143 Stock › Not selling: the server's list of recorded stock with no net sale in its window
 * (`consoleListNotSellingStock`), in the server's order, with ONE suggestion per row. Above it,
 * expired and near-expiry batches (`NearExpiry`). Nothing moves and no price changes from here: a
 * button only opens a form that is filled in and not yet saved.
 *
 * The server says nothing was left sold in the window once returns are taken off, never how long ago
 * the last sale was, so the screen says only that. It covers what had reached the server, and is not proof of what is on the shelf;
 * both are always said. A store the server could not judge is named, and an empty list beside one
 * never reads as "everything sells".
 */
import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import type { NotSellingList, NotSellingRow, StoreNotEvaluated } from "@/lib/not-selling-queries";
import { type NotSellingMay, type Suggestion, suggestionOf } from "@/lib/notSellingLogic";
import { offerAccess } from "@/lib/offerLogic";
import { offerSeedState } from "@/lib/offerSeed";
import { trimQuantity } from "@/lib/quantity";
import { canOpenRefusedSales } from "@/stock-core/countLogic";
import type { PagedState } from "@/stock-core/inventoryRead";
import { useNotSelling } from "@/stock-core/useNotSelling";
import { Link } from "react-router";
import { classicOfferPath } from "../sales/offersLogic";
import { dateTimeYearLabel } from "../today/format";
import { Panel } from "../today/parts";
import { EmptyState, Note } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { NearExpiry } from "./NearExpiry";
import type { StockCopy } from "./copy";
import { PagedFoot, PanelReadError } from "./countParts";
import { countsPath } from "./countsLogic";
import { DraftButton, Loading } from "./parts";
import { Qty } from "./quantity";
import { countSeedLink } from "./reorderDrafts";

const HEADING = "d-stock-notselling-h";
const READ_KEYS = {
  failed: "notSelling.error.failed",
  notFound: "notSelling.error.notFound",
} as const;

/** Always said: what the list covers, and what it does not prove. */
function Notice(): React.JSX.Element {
  const t = useT();
  return (
    <Note kind="info" title={t("notSelling.notes.title")}>
      <p>{t("notSelling.notes.received")}</p>
      <p>{t("notSelling.notes.shelf")}</p>
    </Note>
  );
}

function NotEvaluated({
  stores,
  days,
}: Readonly<{ stores: readonly StoreNotEvaluated[]; days: number }>): React.JSX.Element | null {
  const t = useT();
  if (stores.length === 0) return null;
  return (
    <Note kind="warn" title={t("notSelling.stores.title")}>
      <ul className="d-reorder-notes">
        {stores.map((s) => (
          <li key={s.storeId}>
            {t.rich(
              s.reason === "opened_recently"
                ? "notSelling.stores.openedRecently"
                : "notSelling.stores.noSales",
              { store: <bdi>{s.storeName}</bdi>, days },
            )}
          </li>
        ))}
      </ul>
    </Note>
  );
}

/** The row's facts in words: never colour alone. */
function Facts({ row }: Readonly<{ row: NotSellingRow }>): React.JSX.Element | null {
  const t = useT();
  const lines: React.ReactNode[] = [];
  if (row.catalogStatus !== "active") {
    lines.push(
      <li key="catalog">
        <span className="d-tag">{t(`notSelling.status.${row.catalogStatus}`)}</span>
      </li>,
    );
  }
  if (row.salesState === "cannot_tell") {
    lines.push(<li key="units">{t("notSelling.cannotTell")}</li>);
  } else if (row.unitMismatchLines > 0) {
    lines.push(
      <li key="units">{t("reorder.flag.unitMismatch", { count: row.unitMismatchLines })}</li>,
    );
  }
  if (row.soldLines > 0) {
    lines.push(<li key="sold">{t("notSelling.soldReturned")}</li>);
  }
  if (row.unitsSold.startsWith("-")) {
    lines.push(
      <li key="returns">
        {t.rich("notSelling.returns", {
          qty: (
            <bdi dir="ltr" className="d-num">
              {trimQuantity(row.unitsSold.slice(1))}
            </bdi>
          ),
          unit: <bdi>{row.stockingUnit}</bdi>,
        })}
      </li>,
    );
  }
  const asked = row.askedButUnavailable;
  if (asked.events > 0) {
    lines.push(
      <li key="asked">
        {t("reorder.flag.asked", { events: asked.events, qty: asked.quantityRequested })}
      </li>,
    );
  }
  return lines.length > 0 ? <ul className="d-reorder-notes">{lines}</ul> : null;
}

/** The screen that helps with the suggestion, filled in where it can be; never a write here. */
function NextLink({
  row,
  link,
}: Readonly<{ row: NotSellingRow; link: Suggestion["link"] }>): React.JSX.Element | null {
  const t = useT();
  const { activeStoreId } = useOverviewSession();
  const names = { product: row.productName, store: row.storeName };
  if (link === "count") {
    return (
      <DraftButton
        label={t("reorder.draft.count")}
        name={t("reorder.draft.countFor", names)}
        {...countSeedLink(row.storeId, row.productId, row.productName)}
      />
    );
  }
  if (link === "offer") {
    return (
      <DraftButton
        label={t("notSelling.offer.prepare")}
        name={t("notSelling.offer.prepareFor", names)}
        to={classicOfferPath()}
        state={offerSeedState({ productId: row.productId, storeId: row.storeId })}
      />
    );
  }
  if (link === "counts") {
    return (
      <Link
        className="d-btn d-btn--sm"
        to={countsPath(row.storeId)}
        aria-label={t("notSelling.openCountsFor", names)}
      >
        {t("notSelling.openCounts")}
      </Link>
    );
  }
  if (link === "heldSales") {
    // With no store in scope the refused list takes the row's store from the address.
    const store = activeStoreId === null ? `?store=${encodeURIComponent(row.storeId)}` : "";
    return (
      <Link className="d-btn d-btn--sm" to={`/next/books/refused${store}`}>
        {t("notSelling.openHeld")}
      </Link>
    );
  }
  return null;
}

function Arrival({
  row,
  locale,
}: Readonly<{ row: NotSellingRow; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const arrival = row.lastArrival;
  if (!arrival) return <span className="d-muted">{t("notSelling.arrivalUnknown")}</span>;
  return (
    <>
      <bdi className="d-tnum">{dateTimeYearLabel(arrival.at, locale)}</bdi>
      <span className="d-reorder-sub d-muted">{t(`notSelling.source.${arrival.source}`)}</span>
    </>
  );
}

function Row({
  row,
  may,
  locale,
}: Readonly<{ row: NotSellingRow; may: NotSellingMay; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const suggestion = suggestionOf(row, may);
  return (
    <li className="d-ns-row">
      <div className="d-ns-head">
        <h3>
          <bdi dir="auto">{row.productName}</bdi>
        </h3>
        <p className="d-muted">
          <bdi>{row.storeName}</bdi>
          {row.storeStatus === "inactive" ? (
            <span className="d-tag"> {t("reorder.storeInactive")}</span>
          ) : null}
        </p>
        <Facts row={row} />
      </div>
      <dl className="d-ns-facts">
        <div>
          <dt>{t("stockWhy.onHand")}</dt>
          <dd>
            <Qty value={row.sellableOnHand} unit={row.stockingUnit} />
          </dd>
        </div>
        <div>
          <dt>{t("notSelling.lastArrival")}</dt>
          <dd>
            <Arrival row={row} locale={locale} />
          </dd>
        </div>
      </dl>
      <div className="d-ns-next">
        <p className="d-muted">{t("notSelling.suggestion")}</p>
        <p>
          <strong>{t(suggestion.title)}</strong>
        </p>
        {suggestion.reason ? <p className="d-muted">{t(suggestion.reason)}</p> : null}
        <NextLink row={row} link={suggestion.link} />
      </div>
    </li>
  );
}

/** Nothing listed: said as "nothing" only when every store in scope was judged. */
function Empty({ partial, days }: Readonly<{ partial: boolean; days: number }>): React.JSX.Element {
  const t = useT();
  return partial ? (
    <EmptyState title={t("notSelling.empty.partialTitle")}>
      {t("notSelling.empty.partialBody")}
    </EmptyState>
  ) : (
    <EmptyState title={t("notSelling.empty.title")}>
      {t("notSelling.empty.body", { days })}
    </EmptyState>
  );
}

function Body({
  c,
  list,
  may,
  locale,
}: Readonly<{
  c: StockCopy;
  list: PagedState<NotSellingList>;
  may: NotSellingMay;
  locale: Locale;
}>): React.JSX.Element | null {
  const t = useT();
  if (list.isLoading) return <Loading c={c} height={260} />;
  if (list.error) {
    return <PanelReadError c={c} error={list.error} keys={READ_KEYS} retry={list.retry} />;
  }
  const first = list.rows[0];
  // Each page is computed afresh: the latest one names the stores that could not be judged.
  const latest = list.rows.at(-1);
  if (!first || !latest) return null;
  const rows = list.rows.flatMap((page) => page.rows);
  const days = latest.windowDays;
  return (
    <>
      <div className="d-stock-pad">
        <p>{t("notSelling.lead", { days })}</p>
        <p className="d-muted">
          {t.rich("reorder.context.asOf", {
            asOf: <bdi className="d-tnum">{dateTimeYearLabel(first.asOf, locale)}</bdi>,
          })}
        </p>
        <NotEvaluated stores={latest.storesNotEvaluated} days={days} />
      </div>
      {rows.length === 0 && !list.hasMore ? (
        <Empty partial={latest.storesNotEvaluated.length > 0} days={days} />
      ) : (
        <ul className="d-ns-list">
          {rows.map((row) => (
            <Row key={`${row.storeId}/${row.productId}`} row={row} may={may} locale={locale} />
          ))}
        </ul>
      )}
      <PagedFoot c={c} list={list} keys={READ_KEYS} label={t("reorder.loadMore")} />
    </>
  );
}

export function NotSelling({
  c,
  locale,
  counts,
  writeOffs,
  allowed,
}: Readonly<{
  c: StockCopy;
  locale: Locale;
  /** The member may open Stock › Counts (the workspace's own tab gate). */
  counts: boolean;
  /** The member may open Stock › Write-offs. */
  writeOffs: boolean;
  allowed: ReadonlySet<string>;
}>): React.JSX.Element {
  const t = useT();
  const session = useOverviewSession();
  const storeAccess = useStoreAccess();
  const list = useNotSelling(session);
  const may: NotSellingMay = {
    counts,
    heldSales: canOpenRefusedSales(session.role),
    offers: offerAccess(session.role, storeAccess).canManage && allowed.has("/offers"),
  };
  const shown = list.rows.reduce((n, page) => n + page.rows.length, 0);
  return (
    <>
      <NearExpiry c={c} canWriteOff={writeOffs} />
      <Panel
        id={HEADING}
        title={t("notSelling.title")}
        aside={shown > 0 ? t("reorder.shown", { count: shown }) : undefined}
      >
        <div className="d-stock-pad">
          <Notice />
        </div>
        <Body c={c} list={list} may={may} locale={locale} />
      </Panel>
    </>
  );
}
