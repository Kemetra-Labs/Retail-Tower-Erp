import { glanceWindow } from "@/attention/glanceLogic";
import { type Found, type OpenShiftsToday, RUNOUT_DAYS } from "@/attention/todayPanels";
import type { OverviewSession } from "@/attention/useOverviewPanels";
import {
  type PanelRead,
  type PanelState,
  itemsOf,
  overviewKey,
  readResult,
  usePanelQuery,
} from "@/attention/usePanelQuery";
import { type Locale, useT } from "@/i18n";
import type { LowStockItem } from "@/lib/low-stock-queries";
import { trimQuantity } from "@/lib/quantity";
import { coverToSearch, isZeroQuantity } from "@/lib/reorderSuggestionsLogic";
import { type SaleItem, consoleListSales } from "@/lib/sale-queries";
import { isTrusted } from "@/lib/stockWhyLogic";
import type { UnusualKind } from "@/lib/unusual-results-queries";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Ic } from "../icons";
import { DEVICES_PATH, devicesOf } from "../network/logic";
import { StockWhyPanel, WhyButton, type WhyTarget } from "../stock/StockWhyPanel";
import { Note, trapTab } from "../ui";
import { rowLinkId } from "./Queue";
import { type RowCopy, type TodayCopy, rowCopyOf } from "./copy";
import { dateTimeLabel, fmtAmount, fmtInt, shortRef } from "./format";
import { Sev } from "./parts";
import type { Ctx, QueueRow, SourceId } from "./queue";

/**
 * RT-1721 the record panel: what happened, the count, the period, who can fix it, and the first
 * records, with one primary action that opens the owning screen with its filters. Read-only: no
 * repost, force close or write-off here (D3). An end-edge panel on a desktop, a full-height sheet on
 * a phone (CSS). Esc closes it and returns focus to the row that opened it.
 */
interface PanelProps {
  c: TodayCopy;
  locale: Locale;
  row: QueueRow;
  ctx: Ctx;
  session: OverviewSession;
  loadedAt: number;
  found: Found | undefined;
  openShifts: PanelState<OpenShiftsToday>;
  storeIds: readonly string[];
  name: (storeId: string) => string;
  /** Null when no screen lists the records: the panel then says so instead of offering a link. */
  href: string | null;
  staleMinutes: number | null;
}

/**
 * The owning screen for a source, with the store carried when exactly one store is named. Null when
 * no screen lists the records (sales still waiting in the server's queue).
 */
export function targetHref(
  id: SourceId,
  storeIds: readonly string[],
  variance: string,
): string | null {
  const one = storeIds.length === 1 ? storeIds[0] : undefined;
  const scoped = (path: string) => (one ? `${path}?store=${encodeURIComponent(one)}` : path);
  switch (id) {
    // A failed status read has only a retry, so its row never opens a panel.
    case "system":
      return null;
    case "salesync":
      return null;
    case "repair":
      return "/next/books/repair";
    case "erp":
      return "/erp-connection";
    case "transfers":
      return "/next/stock/transfers";
    case "tills":
      return one ? devicesOf(one) : DEVICES_PATH;
    // RT-1808: an ERPNext rejection is listed in Books › Sync ("Rejected by ERPNext"), never in
    // Repair (the server's capture-sync queue), which by construction cannot hold it.
    case "posting":
      return scoped("/next/books/sync");
    // RT-1785 (Books B1): the Books workspace's Refused view owns the quarantine queue.
    case "quarantine":
      return scoped("/next/books/refused");
    case "stale":
      return one ? `/stores/${one}/open-shifts` : "/stores";
    case "variance":
      return variance;
    // One store opens its receipts; several open Sales.
    case "unusual":
      return one ? `/next/sales/receipts?store=${encodeURIComponent(one)}` : "/next/sales";
    case "unknown":
      // RT-1742 (D8 amendment 1): the Products workspace's Unmatched barcodes view.
      return "/next/products/unmatched";
    case "stockdiff":
      return one ? `/next/stock/diff/${one}` : "/next/stock/diff";
    case "forced":
      return scoped("/shifts/force-closed");
    // The same target as the count: its rows are the shortest cover, listed first there.
    case "runout":
      return `/next/stock/reorder?${coverToSearch(new URLSearchParams(), RUNOUT_DAYS)}`;
    case "low":
      return "/next/stock/low";
    case "counts":
      return "/next/stock/counts";
    case "writeoffs":
      return "/next/stock/writeoffs";
    case "writeoffsExpired":
      return "/next/stock/writeoffs?state=expired";
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

type Line = { key: string; a: React.ReactNode; b?: React.ReactNode; c?: React.ReactNode };

/** RTV-61: said beside a stock figure the server does not trust; "Why?" gives the reason. */
function NotReliable({ row }: Readonly<{ row: Readonly<Record<string, unknown>> }>) {
  const t = useT();
  if (isTrusted(row.trust as LowStockItem["trust"])) return null;
  return <span className="d-muted">{t("stockWhy.notReliable")} </span>;
}

/** RTV-101: says why a close is listed when its drawer agrees; the variance alone reads 0.00. */
function VoidCashToCheck({ row }: Readonly<{ row: Readonly<Record<string, unknown>> }>) {
  const t = useT();
  if (row.voidCashToCheck !== true) return null;
  return <span className="d-muted"> {t("shift.voidCash.toCheck")}</span>;
}

function recordLines(
  id: SourceId,
  p: Pick<PanelProps, "c" | "locale" | "found" | "openShifts" | "name" | "storeIds">,
  onWhy: (target: WhyTarget) => void,
): Line[] {
  const { c, locale, found, openShifts, name, storeIds } = p;
  const sample = found?.sample ?? [];
  const itemLine = (r: Readonly<Record<string, unknown>>, i: number) => ({
    key: `${str(r.storeId)}-${str(r.productId)}-${i}`,
    a: str(r.productName),
    b: str(r.storeName) || name(str(r.storeId)),
  });
  const whyButton = (r: Readonly<Record<string, unknown>>) => (
    <WhyButton
      target={{
        storeId: str(r.storeId),
        storeName: str(r.storeName) || name(str(r.storeId)),
        productId: str(r.productId),
        productName: str(r.productName),
      }}
      onOpen={onWhy}
    />
  );
  switch (id) {
    case "stale":
      return openShifts.status !== "ready"
        ? []
        : openShifts.data.stores
            .filter((s) => s.stuck > 0 && storeIds.includes(s.storeId))
            .slice(0, 3)
            .map((s) => ({
              key: s.storeId,
              a: name(s.storeId),
              b: c.open(s.open),
              c: <span className="d-crit d-num">{s.stuck}</span>,
            }));
    case "writeoffs":
      return sample.map((r, i) => ({
        key: str(r.id) || String(i),
        a: name(str(r.storeId)),
        b: dateTimeLabel(str(r.createdAt), locale),
      }));
    case "tills":
      return sample.map((r, i) => ({
        key: str(r.deviceId) || String(i),
        a: str(r.label) || c.tillNoName,
        b: name(str(r.storeId)),
        c:
          typeof r.secondsSinceHeartbeat === "number"
            ? c.lastSignal(r.secondsSinceHeartbeat)
            : null,
      }));
    case "variance":
      return sample.map((r, i) => ({
        key: str(r.shiftId) || String(i),
        a: name(str(r.storeId)),
        b: dateTimeLabel(str(r.closedAt), locale),
        c: (
          <>
            <span className={`d-num ${str(r.variance).startsWith("-") ? "d-crit" : ""}`}>
              {fmtAmount(str(r.variance), 2)} {c.currency(str(r.currencyCode))}
            </span>
            <VoidCashToCheck row={r} />
          </>
        ),
      }));
    case "unusual":
      return sample.map((r, i) => {
        const counted = str(r.kind) === "reversals_above";
        const amount = (v: unknown) =>
          counted ? str(v) : `${fmtAmount(str(v), 2)} ${c.currency(str(r.currencyCode))}`;
        return {
          key: `${str(r.storeRef)}-${str(r.kind)}-${str(r.currencyCode)}-${i}`,
          a: str(r.storeName),
          b: c.unusualKind(str(r.kind) as UnusualKind, str(r.businessDate)),
          c: (
            <span>
              {c.againstUsual(amount(r.value), amount(r.usual), Number(r.weeksCompared))}
              {r.mayBeIncomplete ? <span className="d-muted"> {c.tillNotHeard}</span> : null}
            </span>
          ),
        };
      });
    case "unknown":
      return sample.map((r, i) => ({
        key: str(r.id) || String(i),
        a: <bdi className="d-mono">{str(r.identifier_value)}</bdi>,
        b: name(str(r.store_id)),
      }));
    case "quarantine":
      return sample.map((r, i) => ({
        key: str(r.quarantineRef) || String(i),
        a: <bdi className="d-mono">{str(r.externalId)}</bdi>,
        b: name(str(r.storeId)),
      }));
    case "runout":
      return sample.map((r, i) => ({
        ...itemLine(r, i),
        c: (
          <span>
            {isZeroQuantity(str(r.sellableOnHand)) ? c.noneLeft : c.daysLeft(str(r.daysOfCover))}{" "}
            {whyButton(r)}
          </span>
        ),
      }));
    case "low":
      return sample.map((r, i) => ({
        ...itemLine(r, i),
        c: (
          <span>
            <span className="d-num">
              {trimQuantity(str(r.sellableOnHand))} / {trimQuantity(str(r.reorderLevel))}
            </span>{" "}
            <NotReliable row={r} />
            {whyButton(r)}
          </span>
        ),
      }));
    case "forced":
      return sample.map((r, i) => ({
        key: str(r.id) || String(i),
        a: name(str(r.storeId)),
        b: dateTimeLabel(str(r.occurredAt), locale),
      }));
    default:
      return [];
  }
}

const FIRST_STORES = 3;

/** The newest failed posting of the first three affected stores (the sales list needs a store). */
function usePostingRecords(
  session: OverviewSession,
  storeIds: readonly string[],
  loadedAt: number,
  active: boolean,
): PanelState<SaleItem[]> {
  const ids = storeIds.slice(0, FIRST_STORES);
  // RT-1808: the same window as the count it lists (the summary read's glance window).
  const { from, to } = glanceWindow(loadedAt);
  return usePanelQuery({
    key: [...overviewKey("today-posting-records", session), ids.join(","), from, to],
    gate: active && ids.length > 0 ? "run" : "skip",
    read: async (): Promise<PanelRead<SaleItem[]>> => {
      const pages = await Promise.all(
        ids.map((store_id) =>
          consoleListSales({ store_id, from, to, erp_posting_state: "failed", page_size: 1 }),
        ),
      );
      const bad = pages.find((r) => r.status >= 400);
      if (bad) return readResult<SaleItem[]>(bad, () => undefined);
      const items = pages.flatMap((r) => (itemsOf(r.data) ?? []) as SaleItem[]);
      return { kind: "ready" as const, data: items };
    },
  });
}

/**
 * RT-1808: a failed sale opens its own receipt in Sales › Receipts (its store, its business day,
 * filtered to its number, its record panel open), so it reads the same number on every screen.
 */
export function receiptHref(
  s: Pick<SaleItem, "saleRef" | "storeRef" | "businessDate" | "saleNumber">,
): string {
  const q = new URLSearchParams({ store: s.storeRef, date: s.businessDate });
  if (s.saleNumber) q.set("number", s.saleNumber);
  q.set("sel", s.saleRef);
  return `/next/sales/receipts?${q.toString()}`;
}

function PostingRecords({
  c,
  state,
  name,
}: Readonly<{
  c: TodayCopy;
  state: PanelState<SaleItem[]>;
  name: (id: string) => string;
}>): React.JSX.Element | null {
  if (state.status === "hidden") return null;
  if (state.status === "loading") return <p className="d-muted">{c.recordsLoading}</p>;
  if (state.status === "error") return <p className="d-muted">{c.needsStoreRead}</p>;
  return (
    <ul className="d-lines">
      {state.data.map((s) => (
        <li key={s.saleRef}>
          <Link to={receiptHref(s)}>
            <bdi className="d-mono">{s.saleNumber ?? shortRef(s.saleRef)}</bdi>
          </Link>
          <span className="d-muted">{name(s.storeRef)}</span>
          <span className="d-num">
            {fmtAmount(s.posTotal, 2)} {c.currency(s.currencyCode)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Facts({
  c,
  row,
  copy,
  count,
  stores,
}: Readonly<{
  c: TodayCopy;
  row: QueueRow;
  copy: RowCopy;
  count: string;
  stores: string;
}>): React.JSX.Element {
  return (
    <dl className="d-kv">
      <dt>{c.count}</dt>
      <dd>{count}</dd>
      {stores ? (
        <>
          <dt>{c.affected}</dt>
          <dd>{stores}</dd>
        </>
      ) : null}
      <dt>{c.whoLabel}</dt>
      <dd>{copy.who}</dd>
      {row.def.period === "now" ? null : (
        <>
          <dt>{c.periodLabel}</dt>
          <dd>{c.period[row.def.period]}</dd>
        </>
      )}
      {copy.target ? (
        <>
          <dt>{c.handledIn}</dt>
          <dd>{copy.target}</dd>
        </>
      ) : null}
    </dl>
  );
}

/** At or under this width the panel is a full-height sheet (today.css), so it behaves as a modal. */
const SHEET_QUERY = "(max-width: 1024px)";
/** `query`: a workspace whose inspector turns into a sheet at another width (Products: below 1280). */
export const isSheet = (query: string = SHEET_QUERY): boolean => window.matchMedia(query).matches;

/**
 * As a sheet it covers the page, so everything behind it is inert while it is open and Tab stays in
 * it. On a desktop it is a non-modal inspector and nothing here applies.
 */
/** Marks every sibling along the path from `node` up to `root` inert; returns what it marked. */
function inertAround(node: HTMLElement, root: HTMLElement | null): HTMLElement[] {
  const marked: HTMLElement[] = [];
  for (let el: HTMLElement | null = node; el && el !== root; el = el.parentElement) {
    for (const sib of Array.from(el.parentElement?.children ?? [])) {
      if (sib === el || !(sib instanceof HTMLElement) || sib.hasAttribute("inert")) continue;
      // A toast, and a sheet's own backdrop (a click there closes it), stay live.
      if (sib.classList.contains("d-toast") || sib.hasAttribute("data-sheet-keep")) continue;
      sib.setAttribute("inert", "");
      marked.push(sib);
    }
  }
  return marked;
}

export function useSheetContainment(
  ref: React.RefObject<HTMLElement | null>,
  query: string = SHEET_QUERY,
): void {
  // Follows the breakpoint: widening past it releases the page, narrowing contains it again.
  const [sheet, setSheet] = useState(() => isSheet(query));
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const onChange = () => setSheet(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [query]);
  useEffect(() => {
    const node = ref.current;
    if (!node || !sheet) return;
    const root = node.closest<HTMLElement>("[data-ui=vnext]");
    const inerted = inertAround(node, root);
    return () => {
      for (const sib of inerted) sib.removeAttribute("inert");
    };
  }, [ref, sheet]);
}

/** One primary action, or the words for why there is none. */
function PanelAction({
  c,
  copy,
  href,
  canFix,
  widen,
}: Readonly<{
  c: TodayCopy;
  copy: RowCopy;
  href: string | null;
  canFix: boolean;
  /** The count covers the whole business, but Books › Sales to repair shows the selected store. */
  widen: boolean;
}>): React.JSX.Element {
  if (href === null) return <span className="d-muted">{c.noScreen}</span>;
  return canFix ? (
    <>
      <Link className="d-btn d-btn--primary" to={href}>
        {copy.screen}
        <Ic name="arrow" size="sm" flip />
      </Link>
      {widen ? <span className="d-muted">{c.widenHint}</span> : null}
    </>
  ) : (
    <span className="d-muted">
      {c.viewOnlyFixedBy}
      {copy.who}
    </span>
  );
}

export function RecordPanel(p: Readonly<PanelProps>): React.JSX.Element {
  const { c, row, ctx, storeIds, name, href } = p;
  const [params] = useSearchParams();
  const ref = useRef<HTMLElement>(null);
  const id = row.def.id;
  const copy = rowCopyOf(c, row, p.staleMinutes);
  const canFix = row.def.canFix(ctx);

  // Declared first, so on close its cleanup lifts `inert` before the focus effect's cleanup runs (RT-1802).
  useSheetContainment(ref);
  // Opening the panel moves focus into it; closing returns it to the row that opened it.
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    return () => document.getElementById(rowLinkId(id))?.focus({ preventScroll: true });
  }, [id]);

  const close = new URLSearchParams(params);
  close.delete("sel");
  const closeTo = { search: close.toString() ? `?${close.toString()}` : "" };
  const posting = usePostingRecords(p.session, storeIds, p.loadedAt, id === "posting");
  const [why, setWhy] = useState<WhyTarget | null>(null);
  const lines = recordLines(id, p, setWhy);
  const countText =
    row.n === undefined
      ? c.noFigure
      : `${fmtInt(row.n)}${row.plus ? "+" : ""} ${c.unit(row.unit, row.plus ? 3 : row.n)}`;

  return (
    <aside
      ref={ref}
      className="d-insp d-today-panel"
      aria-labelledby="d-today-panel-h"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Tab" && isSheet()) trapTab(e.currentTarget, e.nativeEvent);
        if (e.key === "Escape") {
          e.stopPropagation();
          (document.getElementById("d-today-panel-close") as HTMLElement | null)?.click();
        }
      }}
    >
      <div className="d-insp__h">
        <Sev tier={row.tier} />
        <h2 id="d-today-panel-h">{copy.title}</h2>
        <span className="sp" />
        <Link
          id="d-today-panel-close"
          className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
          to={closeTo}
          replace
          aria-label={c.panelClose}
        >
          <Ic name="x" size="sm" />
        </Link>
      </div>
      <div className="d-insp__a">
        <PanelAction
          c={c}
          copy={copy}
          href={href}
          canFix={canFix}
          widen={id === "repair" && p.session.activeStoreId !== null}
        />
      </div>
      <div className="d-insp__b">
        <Note kind={row.tier}>
          <b>{c.what}</b>
          {copy.why}
        </Note>
        <Facts
          c={c}
          row={row}
          copy={copy}
          count={countText}
          stores={row.signal ? c.wholeBusiness : storeIds.map(name).join(", ")}
        />
        {id === "posting" || lines.length > 0 ? (
          <div>
            <h3 className="d-h3">{c.firstRecords}</h3>
            {id === "posting" ? (
              <PostingRecords c={c} state={posting} name={name} />
            ) : (
              <ul className="d-lines">
                {lines.map((l) => (
                  <li key={l.key}>
                    <span>{l.a}</span>
                    {l.b ? <span className="d-muted">{l.b}</span> : <span />}
                    {l.c ?? <span />}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
      {why ? <StockWhyPanel target={why} onClose={() => setWhy(null)} /> : null}
    </aside>
  );
}
