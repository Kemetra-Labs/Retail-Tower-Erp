import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import { trimQuantity } from "@/lib/quantity";
import type { ReorderEntry, ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import {
  coverFromSearch,
  coverOptions,
  coverToSearch,
  coverWordKey,
  isZeroQuantity,
  understateReasons,
} from "@/lib/reorderSuggestionsLogic";
import { rowReasonKey } from "@/lib/stockWhyLogic";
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
 * Read-only: it orders, reserves and sends nothing, and links to Purchasing and Transfers only
 * where the member may open them. The target cover is in the URL (`?cover=`, the contract default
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

/** The target selector: writes the URL at once (one new read from the first page). */
function CoverOptions({
  cover,
  onChange,
}: Readonly<{ cover: number; onChange: (days: number) => void }>): React.JSX.Element {
  const t = useT();
  const id = useId();
  return (
    <form
      className="d-panel d-stock-pad d-reorder-options"
      aria-label={t("reorder.options")}
      onSubmit={(e) => e.preventDefault()}
      // The target writes the URL; it is not unsaved work for the shell's leave guard.
      data-dirty-guard="off"
    >
      <label className="d-field" htmlFor={`${id}-cover`}>
        <span className="lbl">{t("reorder.cover.label")}</span>
        <span className="d-input">
          <select
            id={`${id}-cover`}
            value={cover}
            onChange={(e) => onChange(Number(e.target.value))}
          >
            {coverOptions(cover).map((d) => (
              <option key={d} value={d}>
                {t("reorder.days", { count: d })}
              </option>
            ))}
          </select>
        </span>
      </label>
    </form>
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
 * Opens "New transfer" filled in from this row; the person reviews and saves it there. A button, not a
 * link: what it carries is not in the address, so a new tab would open an empty form.
 */
function DraftButton({ proposal }: Readonly<{ proposal: TransferProposal }>): React.JSX.Element {
  const t = useT();
  const navigate = useNavigate();
  const { productName: product, storeName: store } = proposal;
  return (
    <span className="d-reorder-draft">
      <Button
        size="sm"
        aria-label={t("reorder.draft.openFor", { product, store })}
        onClick={() => void navigate(PROPOSAL_HREF, { state: proposalState(proposal) })}
      >
        {t("reorder.draft.open")}
      </Button>
    </span>
  );
}

/** Which rows may open a draft: none without the Transfers tab. */
type DraftOf = (row: ReorderSuggestion) => TransferProposal | null;

/** `scopedAway`: a selected store can only send from itself, so its shortage is drafted unscoped. */
function useDrafts(
  transfers: boolean,
  entries: readonly ReorderEntry[],
): { draftOf: DraftOf; scopedAway: boolean } {
  const { activeStoreId } = useOverviewSession();
  const mine = useShell().adapter.useStores().rows;
  const from = (row: ReorderSuggestion, active: string | null) =>
    transfers && canSendInto(row.storeId, active, mine) ? proposalOf(row) : null;
  return {
    draftOf: (row) => from(row, activeStoreId),
    scopedAway: activeStoreId !== null && entries.some(({ row }) => from(row, null) !== null),
  };
}

function Row({
  row,
  draft,
  onWhy,
}: Readonly<{
  row: ReorderSuggestion;
  draft: TransferProposal | null;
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
        {draft ? <DraftButton proposal={draft} /> : null}
      </td>
    </tr>
  );
}

function Table({
  entries,
  draftOf,
  onWhy,
}: Readonly<{
  entries: readonly ReorderEntry[];
  draftOf: DraftOf;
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
              draft={draftOf(row)}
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
  draftOf,
  cover,
  locale,
}: Readonly<{
  c: StockCopy;
  list: PagedState<ReorderEntry>;
  draftOf: DraftOf;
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
      <Table entries={list.rows} draftOf={draftOf} onWhy={setWhy} />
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
}: Readonly<{
  c: StockCopy;
  locale: Locale;
  /** The member may open Stock › Purchasing (the workspace's own tab gate). */
  purchasing: boolean;
  /** The member may open Stock › Transfers (the workspace's own tab gate). */
  transfers: boolean;
}>): React.JSX.Element {
  const t = useT();
  const session = useOverviewSession();
  const [search, setSearch] = useSearchParams();
  const cover = coverFromSearch(search);
  const list = useReorderSuggestions(session, cover);
  const { draftOf, scopedAway } = useDrafts(transfers, list.rows);
  return (
    <>
      <CoverOptions cover={cover} onChange={(d) => setSearch(coverToSearch(search, d))} />
      <ProposalNotice />
      <Panel
        id={LIST_H}
        title={t("reorder.title")}
        aside={list.rows.length > 0 ? t("reorder.shown", { count: list.rows.length }) : undefined}
      >
        <p className="d-stock-pad">{t("reorder.lead")}</p>
        <Body c={c} list={list} draftOf={draftOf} cover={cover} locale={locale} />
        {scopedAway ? <p className="d-stock-foot d-muted">{t("reorder.draft.allStores")}</p> : null}
        <NextSteps purchasing={purchasing} transfers={transfers} />
      </Panel>
    </>
  );
}
