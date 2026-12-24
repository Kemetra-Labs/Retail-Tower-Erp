import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import { trimQuantity } from "@/lib/quantity";
import { ramadanReminder } from "@/lib/ramadan";
import type { ReorderEntry, ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import {
  type ReorderAssumptions,
  assumptionOptions,
  assumptionToSearch,
  assumptionsFromSearch,
  coverFromSearch,
  coverOptions,
  coverToSearch,
  coverWordKey,
  isZeroQuantity,
  understateReasons,
} from "@/lib/reorderSuggestionsLogic";
import { rowReasonKey } from "@/lib/stockWhyLogic";
import { useOrdersSwitch } from "@/lib/usePurchaseOrders";
import type { PagedState } from "@/stock-core/inventoryRead";
import { useReorderSuggestions } from "@/stock-core/useReorderSuggestions";
import { useId, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel, fmtInt, shortDate } from "../today/format";
import { Panel } from "../today/parts";
import { Button, EmptyState, Note, Pill } from "../ui";
import { SalesOffNote, StockWhyPanel, WhyButton, type WhyTarget } from "./StockWhyPanel";
import type { StockCopy } from "./copy";
import { CountReadError } from "./countParts";
import { LoadMore, Loading } from "./parts";
import { Qty } from "./quantity";
import { countDraftLink, orderDraftLink } from "./reorderDrafts";
import {
  PROPOSAL_HREF,
  type TransferProposal,
  canSendInto,
  proposalOf,
  proposalState,
} from "./transferProposal";

/**
 * RT-1841 Stock › Reorder (RT-1824 slice 2): the server's reorder proposals
 * (`consoleListReorderSuggestions`, RT-1840) for the scope header's store, or for the whole scope.
 * It orders, reserves and sends nothing, and links to Purchasing and Transfers only
 * where the member may open them. RTV-86: a row may also open "New order" or a count, filled in. The target cover is in the URL (`?cover=`, the contract default
 * 14 stays out of it). Every figure is the server's, in the server's order: a null is the word
 * Unknown, never 0, and nothing is computed here (UX-13.5). The figures are what the tills have
 * sent (`received_only`), so the notice saying so is always shown.
 *
 * RTV-65: a row whose figure is trusted and that suggests a quantity links to "New transfer" with
 * that store, product and quantity filled in. The link records nothing.
 */
const LIST_H = "d-stock-reorder-h";
const PURCHASING_PATH = "/next/stock/purchasing/receipts";
const TRANSFERS_PATH = "/next/stock/transfers";
const READ_KEYS = { failed: "reorder.error.failed", notFound: "reorder.error.notFound" } as const;

/** One selector that writes the URL at once. */
function Choice({
  label,
  value,
  options,
  word,
  onChange,
}: Readonly<{
  label: string;
  value: number;
  options: readonly number[];
  word: (n: number) => string;
  onChange: (n: number) => void;
}>): React.JSX.Element {
  const id = useId();
  return (
    <label className="d-field" htmlFor={id}>
      <span className="lbl">{label}</span>
      <span className="d-input">
        <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))}>
          {options.map((n) => (
            <option key={n} value={n}>
              {word(n)}
            </option>
          ))}
        </select>
      </span>
    </label>
  );
}

/** The target and the person's two assumptions, each in the URL (one new read from page one). */
function ReorderOptions({
  cover,
  assumed,
  search,
  setSearch,
}: Readonly<{
  cover: number;
  assumed: ReorderAssumptions;
  search: URLSearchParams;
  setSearch: (next: URLSearchParams) => void;
}>): React.JSX.Element {
  const t = useT();
  const days = (n: number) => t("reorder.days", { count: n });
  return (
    <form
      className="d-panel d-stock-pad d-reorder-options"
      aria-label={t("reorder.options")}
      onSubmit={(e) => e.preventDefault()}
      // These write the URL; they are not unsaved work for the shell's leave guard.
      data-dirty-guard="off"
    >
      <Choice
        label={t("reorder.cover.label")}
        value={cover}
        options={coverOptions(cover)}
        word={days}
        onChange={(n) => setSearch(coverToSearch(search, n))}
      />
      <Choice
        label={t("reorder.lead.label")}
        value={assumed.lead}
        options={assumptionOptions("lead", assumed.lead)}
        word={days}
        onChange={(n) => setSearch(assumptionToSearch(search, "lead", n))}
      />
      <Choice
        label={t("reorder.change.label")}
        value={assumed.change}
        options={assumptionOptions("change", assumed.change)}
        word={(n) =>
          n === 0
            ? t("reorder.change.same")
            : t(n > 0 ? "reorder.change.more" : "reorder.change.less", { percent: Math.abs(n) })
        }
        onChange={(n) => setSearch(assumptionToSearch(search, "change", n))}
      />
    </form>
  );
}

/** Ramadan in the days to cover but not in the sales period, or the other way round. */
function RamadanNote({
  entry,
  horizon,
}: Readonly<{ entry: ReorderEntry | undefined; horizon: number }>): React.JSX.Element | null {
  const t = useT();
  if (!entry) return null;
  const { window, asOf } = entry.page;
  const which = ramadanReminder(window.from, 28, Date.parse(asOf), horizon);
  if (!which) return null;
  return (
    <Note kind="warn" title={t("reorder.ramadan.title")}>
      <p>{t(which === "ahead" ? "reorder.ramadan.ahead" : "reorder.ramadan.after")}</p>
    </Note>
  );
}

/** Always shown: a proposal, never an order; and only what the server had received. */
function ProposalNotice(): React.JSX.Element {
  const t = useT();
  return (
    <Note kind="info" title={t("reorder.notice.title")}>
      <p>{t("reorder.notice.proposal")}</p>
      <p>{t("reorder.notice.received")}</p>
      <p>{t("reorder.flag.askedNote")}</p>
    </Note>
  );
}

function Context({
  entry,
  cover,
  locale,
}: Readonly<{ entry: ReorderEntry | undefined; cover: number; locale: Locale }>) {
  const t = useT();
  const target = t("reorder.context.target", { days: t("reorder.days", { count: cover }) });
  if (!entry) return <p className="d-muted d-stock-pad">{target}</p>;
  const { page } = entry;
  const parts = [
    t.rich("reorder.context.asOf", {
      asOf: <bdi className="d-tnum">{dateTimeYearLabel(page.asOf, locale)}</bdi>,
    }),
    t.rich("reorder.context.window", {
      from: <bdi className="d-tnum">{shortDate(page.window.from, locale)}</bdi>,
      to: <bdi className="d-tnum">{shortDate(page.window.to, locale)}</bdi>,
    }),
    target,
  ];
  return (
    <p className="d-muted d-stock-pad">{parts.flatMap((p, i) => [i > 0 ? " · " : null, p])}</p>
  );
}

function Sold({ row }: Readonly<{ row: ReorderSuggestion }>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <Qty value={row.unitsSold} unit={row.stockingUnit} />
      {row.shortHistory ? (
        <span className="d-reorder-sub d-muted">
          {row.coveredDays === 0
            ? t("reorder.history.none")
            : t("reorder.history.short", { count: row.coveredDays })}
        </span>
      ) : null}
    </>
  );
}

function OnHand({ row }: Readonly<{ row: ReorderSuggestion }>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <Qty value={row.sellableOnHand} unit={row.stockingUnit} />
      {isZeroQuantity(row.inboundInTransit) ? null : (
        <span className="d-reorder-sub d-muted">
          {t.rich("reorder.inbound", {
            qty: (
              <bdi dir="ltr" className="d-num">
                {trimQuantity(row.inboundInTransit)}
              </bdi>
            ),
            unit: <span className="d-muted">{row.stockingUnit ?? ""}</span>,
          })}
        </span>
      )}
      {isZeroQuantity(row.onOrder) ? null : (
        <span className="d-reorder-sub d-muted">
          {t.rich("reorder.onOrder", {
            qty: (
              <bdi dir="ltr" className="d-num">
                {trimQuantity(row.onOrder)}
              </bdi>
            ),
            unit: <span className="d-muted">{row.stockingUnit ?? ""}</span>,
          })}
        </span>
      )}
    </>
  );
}

function Cover({ row }: Readonly<{ row: ReorderSuggestion }>): React.JSX.Element {
  const t = useT();
  const word = coverWordKey(row);
  if (word) return <span className="d-reorder-word d-muted">{t(word)}</span>;
  return <Qty value={row.daysOfCover} />;
}

/** The row's flags in words: never colour alone, never added to a figure. */
function Notes({ row }: Readonly<{ row: ReorderSuggestion }>): React.JSX.Element | null {
  const t = useT();
  const reasons = understateReasons(row);
  const asked = row.askedButUnavailable;
  const lines: React.ReactNode[] = [];
  const untrusted = rowReasonKey(row.trust);
  if (untrusted) {
    lines.push(
      <li key="trust" className="d-why-reason">
        {t(untrusted)}
      </li>,
    );
  }
  if (row.velocityMayUnderstate) {
    lines.push(
      <li key="understate">
        <Pill kind="warn">{t("reorder.flag.understate")}</Pill>
      </li>,
    );
  }
  if (reasons.includes("empty-shelf")) {
    lines.push(<li key="shelf">{t("reorder.flag.emptyShelf")}</li>);
  }
  if (asked.events > 0) {
    lines.push(
      <li key="asked">
        {t("reorder.flag.asked", {
          events: fmtInt(asked.events),
          qty: fmtInt(asked.quantityRequested),
        })}
      </li>,
    );
  }
  if (row.unitMismatchLines > 0) {
    lines.push(
      <li key="units">{t("reorder.flag.unitMismatch", { count: row.unitMismatchLines })}</li>,
    );
  }
  return lines.length > 0 ? <ul className="d-reorder-notes">{lines}</ul> : null;
}

/**
 * Opens a form filled in from this row; the person reviews and saves it there. A button, not a link:
 * what it carries is not in the address, so a new tab would open an empty form.
 */
function DraftButton({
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

/** The forms a row may open: a transfer, a purchase order, or a count that would fix its figure. */
interface RowDrafts {
  transfer: TransferProposal | null;
  order: ReturnType<typeof orderDraftLink> | null;
  count: ReturnType<typeof countDraftLink>;
}

function Drafts({
  row,
  drafts,
}: Readonly<{ row: ReorderSuggestion; drafts: RowDrafts }>): React.JSX.Element {
  const t = useT();
  const names = { product: row.productName, store: row.storeName };
  const { transfer, order, count } = drafts;
  return (
    <>
      {transfer ? (
        <DraftButton
          label={t("reorder.draft.open")}
          name={t("reorder.draft.openFor", names)}
          to={PROPOSAL_HREF}
          state={proposalState(transfer)}
        />
      ) : null}
      {order ? (
        <DraftButton
          label={t("reorder.draft.order")}
          name={t("reorder.draft.orderFor", names)}
          {...order}
        />
      ) : null}
      {count ? (
        <DraftButton
          label={t("reorder.draft.count")}
          name={t("reorder.draft.countFor", names)}
          {...count}
        />
      ) : null}
    </>
  );
}

type DraftsOf = (row: ReorderSuggestion) => RowDrafts;

/** `scopedAway`: a selected store can only send from itself, so its shortage is drafted unscoped. */
function useDrafts(
  may: Readonly<{ transfers: boolean; purchasing: boolean; counts: boolean }>,
  entries: readonly ReorderEntry[],
): { draftsOf: DraftsOf; scopedAway: boolean } {
  const { activeStoreId, tenantId } = useOverviewSession();
  const mine = useShell().adapter.useStores().rows;
  // Asked only where the member has Purchasing; off or unread offers no order.
  const ordersOn = useOrdersSwitch(may.purchasing ? tenantId : null).state === "on";
  const from = (row: ReorderSuggestion, active: string | null) =>
    may.transfers && canSendInto(row.storeId, active, mine) ? proposalOf(row) : null;
  const orderOf = (row: ReorderSuggestion) => {
    const proposal = ordersOn ? proposalOf(row) : null;
    return proposal ? orderDraftLink(proposal) : null;
  };
  return {
    draftsOf: (row) => ({
      transfer: from(row, activeStoreId),
      order: orderOf(row),
      count: may.counts ? countDraftLink(row) : null,
    }),
    scopedAway: activeStoreId !== null && entries.some(({ row }) => from(row, null) !== null),
  };
}

function Row({
  row,
  drafts,
  onWhy,
}: Readonly<{
  row: ReorderSuggestion;
  drafts: RowDrafts;
  onWhy: (target: WhyTarget) => void;
}>): React.JSX.Element {
  const t = useT();
  return (
    <tr data-cover={row.coverState}>
      <th scope="row" className="em">
        <span className="d-why">
          <bdi>{row.productName}</bdi>
          <WhyButton target={row} onOpen={onWhy} />
        </span>
        <Notes row={row} />
      </th>
      <td>
        <bdi>{row.storeName}</bdi>
        {row.storeStatus === "inactive" ? (
          <span className="d-tag"> {t("reorder.storeInactive")}</span>
        ) : null}
      </td>
      <td className="r">
        <Sold row={row} />
      </td>
      <td className="r">
        {/* No complete day of sales: the server's 0 is not a measured pace, so it reads Unknown. */}
        <Qty value={row.coveredDays === 0 ? null : row.velocityPerDay} />
      </td>
      <td className="r">
        <OnHand row={row} />
      </td>
      <td className="r">
        <Cover row={row} />
      </td>
      <td className="r em">
        <Qty value={row.coveredDays === 0 ? null : row.suggestedQuantity} unit={row.stockingUnit} />
        {row.reorderLevel === null ? null : (
          <span className="d-reorder-sub d-muted">
            {t.rich("reorder.level", {
              qty: (
                <bdi dir="ltr" className="d-num">
                  {trimQuantity(row.reorderLevel)}
                </bdi>
              ),
            })}
          </span>
        )}
        <Drafts row={row} drafts={drafts} />
      </td>
    </tr>
  );
}

function Table({
  entries,
  draftsOf,
  onWhy,
}: Readonly<{
  entries: readonly ReorderEntry[];
  draftsOf: DraftsOf;
  onWhy: (target: WhyTarget) => void;
}>): React.JSX.Element {
  const t = useT();
  const caption = t("reorder.table.caption");
  return (
    <ScrollRegion caption={caption}>
      <table className="d-table d-reorder-table">
        <caption className="d-sr">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t("reorder.col.product")}</th>
            <th scope="col">{t("reorder.col.store")}</th>
            <th scope="col" className="r">
              {t("reorder.col.sold")}
            </th>
            <th scope="col" className="r">
              {t("reorder.col.velocity")}
            </th>
            <th scope="col" className="r">
              {t("reorder.col.onHand")}
            </th>
            <th scope="col" className="r">
              {t("reorder.col.cover")}
            </th>
            <th scope="col" className="r">
              {t("reorder.col.suggested")}
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map(({ row }) => (
            <Row
              key={`${row.storeId}/${row.productId}`}
              row={row}
              drafts={draftsOf(row)}
              onWhy={onWhy}
            />
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function Body({
  c,
  list,
  draftsOf,
  cover,
  locale,
}: Readonly<{
  c: StockCopy;
  list: PagedState<ReorderEntry>;
  draftsOf: DraftsOf;
  cover: number;
  locale: Locale;
}>): React.JSX.Element {
  const t = useT();
  const [why, setWhy] = useState<WhyTarget | null>(null);
  if (list.isLoading) return <Loading c={c} height={260} />;
  if (list.error) {
    return (
      <div className="d-stock-pad">
        <CountReadError
          error={list.error}
          keys={READ_KEYS}
          retry={list.retry}
          retryLabel={c.retry}
        />
      </div>
    );
  }
  if (list.rows.length === 0 && !list.hasMore) {
    return (
      <>
        <Context entry={undefined} cover={cover} locale={locale} />
        <EmptyState title={t("reorder.empty.title")}>{t("reorder.empty.body")}</EmptyState>
      </>
    );
  }
  return (
    <>
      <Context entry={list.rows[0]} cover={cover} locale={locale} />
      <SalesOffNote salesLowerStock={list.rows[0].page.salesLowerStock} />
      <Table entries={list.rows} draftsOf={draftsOf} onWhy={setWhy} />
      {why ? <StockWhyPanel target={why} onClose={() => setWhy(null)} /> : null}
      {list.inlineError ? (
        <div className="d-stock-pad">
          <CountReadError
            error={list.inlineError}
            keys={READ_KEYS}
            retry={list.retry}
            retryLabel={c.retry}
          />
        </div>
      ) : null}
      <LoadMore c={c} list={list} label={t("reorder.loadMore")} />
    </>
  );
}

/** Where a person acts on a proposal: only the screens the member may open, never a write here. */
function NextSteps({
  purchasing,
  transfers,
}: Readonly<{ purchasing: boolean; transfers: boolean }>): React.JSX.Element | null {
  const t = useT();
  if (!purchasing && !transfers) return null;
  return (
    <p className="d-stock-foot d-muted">
      <span>{t("reorder.next.label")}</span>
      {purchasing ? (
        <Link className="d-btn d-btn--text" to={PURCHASING_PATH}>
          {t("reorder.next.purchasing")}
        </Link>
      ) : null}
      {transfers ? (
        <Link className="d-btn d-btn--text" to={TRANSFERS_PATH}>
          {t("reorder.next.transfers")}
        </Link>
      ) : null}
    </p>
  );
}

export function Reorder({
  c,
  locale,
  purchasing,
  transfers,
  counts,
}: Readonly<{
  c: StockCopy;
  locale: Locale;
  /** The member may open Stock › Counts (the workspace's own tab gate). */
  counts: boolean;
  /** The member may open Stock › Purchasing (the workspace's own tab gate). */
  purchasing: boolean;
  /** The member may open Stock › Transfers (the workspace's own tab gate). */
  transfers: boolean;
}>): React.JSX.Element {
  const t = useT();
  const session = useOverviewSession();
  const [search, setSearch] = useSearchParams();
  const cover = coverFromSearch(search);
  const assumed = assumptionsFromSearch(search);
  const list = useReorderSuggestions(session, cover, assumed);
  const may = { transfers, purchasing, counts };
  const { draftsOf, scopedAway } = useDrafts(may, list.rows);
  return (
    <>
      <ReorderOptions cover={cover} assumed={assumed} search={search} setSearch={setSearch} />
      <ProposalNotice />
      <RamadanNote entry={list.rows[0]} horizon={cover + assumed.lead} />
      <Panel
        id={LIST_H}
        title={t("reorder.title")}
        aside={list.rows.length > 0 ? t("reorder.shown", { count: list.rows.length }) : undefined}
      >
        <p className="d-stock-pad">{t("reorder.lead")}</p>
        <Body c={c} list={list} draftsOf={draftsOf} cover={cover} locale={locale} />
        {scopedAway ? <p className="d-stock-foot d-muted">{t("reorder.draft.allStores")}</p> : null}
        <NextSteps purchasing={purchasing} transfers={transfers} />
      </Panel>
    </>
  );
}
