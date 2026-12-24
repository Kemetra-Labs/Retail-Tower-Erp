/**
 * RTV-64 — the three sources of `mst-pack/1`, read in process with the caller's own session context, so each
 * read applies the caller's store scope and RLS itself. Every read is one call.
 *
 *   rex  consoleGetReorderExplanation   one product at one store (ST-01)
 *   rsl  consoleListReorderSuggestions  its first page of 100 rows, at the list's own 14 days (ST-02, ST-04)
 *   lsl  consoleListLowStock            its first 20 rows and its counts (ST-03)
 *
 * TRUST (RTV-54, RTV-61) is the reads' own: a row that is not trusted already has no days of cover and no
 * suggested quantity. Here such a row is never put among the products to reorder; it is listed apart with its
 * reason, so "nothing to reorder" is never said over a figure nobody can trust. Nor is it said over a product
 * whose pace could not be measured (no recorded stock, no day covered, sales only in another unit): the list
 * suggests nothing for it either, and it is listed apart too.
 *
 * Copied as returned. The one thing read off a value is whether a suggested quantity is above zero, from its
 * decimal text. Nothing is counted: a list that was cut says so (`truncated_list`).
 */
import {
  LowStockNotFoundError,
  REORDER_LIMIT_MAX,
  REORDER_TARGET_DEFAULT,
  ReorderNotFoundError,
  type ConsoleLowStockService,
  type ConsoleReorderSuggestionList,
  type ConsoleReorderSuggestionsService,
  type ReorderExplanationService,
  type ReorderSuggestion,
  type StockTrust,
} from "../../inventory/stock-answer-reads.module";
import { stripBidi } from "../language/lexicon";
import type { Tier0ReadCtx } from "../tier0/evidence";
import { MST_LIST_ROWS, type MstDecline, type MstGap, type MstNotice } from "./mst.constants";
import type { MstRecordedOutcome } from "./mst.outcomes";
import type { Fact, SourceRead, StateEnum } from "./mst.pack";
import { refOf, TENANT, type MstNs } from "./mst.refs";
import type { ManagerStockExplainRequest } from "./mst.request";

export type ExplanationRead = Pick<ReorderExplanationService, "explain">;
export type ReorderRead = Pick<ConsoleReorderSuggestionsService, "list">;
export type LowStockRead = Pick<ConsoleLowStockService, "list">;

/** The evidence a build accumulates before the pack is assembled. */
export interface Built {
  readonly sources: SourceRead[];
  readonly facts: Map<string, Fact>;
  readonly notices: MstNotice[];
  readonly declined: MstDecline[];
  readonly gaps: MstGap[];
}

export type ReadCtx = Tier0ReadCtx<ManagerStockExplainRequest, Built, MstRecordedOutcome>;

/** Writes the facts under one ref prefix, each with its unit. */
class FactWriter {
  constructor(
    private readonly built: Built,
    private readonly ns: MstNs,
    private readonly scopeRef: string,
    private readonly prefix = "",
  ) {}

  private put(path: string, fact: Fact): void {
    this.built.facts.set(refOf(this.ns, this.scopeRef, `${this.prefix}${path}`), fact);
  }

  plain(unit: "quantity" | "count" | "time" | "date" | "ref", values: Readonly<Record<string, string | number | null>>): void {
    for (const [path, value] of Object.entries(values)) this.put(path, { value, unit });
  }

  text(path: string, value: string | null): void {
    this.put(path, { value: value === null ? null : stripBidi(value), unit: "text" });
  }

  state(path: string, vocabulary: StateEnum, value: string | null): void {
    this.put(path, { value, unit: "state", enum: vocabulary });
  }
}

/** Ends the build with the non-disclosing 404 when the read refused the store or the product. */
async function orNotFound<T>(rc: ReadCtx, refused: new () => Error, read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof refused) rc.stop("not_found");
    throw err;
  }
}

function markTruncated(built: Built): void {
  built.notices.push("truncated_list");
  built.declined.push("partial_data_not_conclusive");
}

/** What every stock answer states about its figures. */
function markStock(built: Built, salesLowerStock: boolean): void {
  built.notices.push("received_only");
  built.gaps.push("terminals_may_hold_unsent_sales");
  if (!salesLowerStock) built.notices.push("sales_do_not_lower_stock");
}

/** The product, its recorded stock and whether that stock can be trusted: on every listed row of every source. */
function putStock(
  facts: FactWriter,
  row: {
    readonly storeId: string;
    readonly productId: string;
    readonly productName: string;
    readonly stockingUnit: string | null;
    readonly sellableOnHand: string | null;
    readonly trust: StockTrust;
  },
): void {
  facts.plain("ref", { storeId: row.storeId, productId: row.productId });
  facts.text("productName", row.productName);
  facts.text("stockingUnit", row.stockingUnit);
  facts.plain("quantity", { sellableOnHand: row.sellableOnHand });
  facts.state("trust.state", "trust_state", row.trust.state);
  facts.state("trust.reason", "trust_reason", row.trust.reason);
  facts.plain("time", { "trust.lastCountedAt": row.trust.lastCountedAt });
}

type PaceFields = Pick<ReorderSuggestion, "inboundInTransit" | "unitsSold" | "velocityPerDay" | "daysOfCover" | "coverState" | "coveredDays" | "unitMismatchLines" | "velocityMayUnderstate">;

/** What a pace may hide, said once for the answer whatever product it is about. */
function markPace(built: Built, row: PaceFields, shortHistory: boolean): void {
  if (shortHistory) built.notices.push("short_history");
  if (row.unitMismatchLines > 0) built.notices.push("other_units_not_counted");
  if (row.velocityMayUnderstate) built.notices.push("pace_may_understate");
}

/** The pace figures the explanation and the list share. */
function putPace(facts: FactWriter, row: PaceFields): void {
  facts.plain("quantity", {
    inboundInTransit: row.inboundInTransit,
    unitsSold: row.unitsSold,
    velocityPerDay: row.velocityPerDay,
    daysOfCover: row.daysOfCover,
  });
  facts.state("coverState", "cover_state", row.coverState);
  facts.plain("count", { coveredDays: row.coveredDays });
}

/** ST-01: whether the product's stock can be trusted, the days left when it can, and what the records show. */
export async function readProduct(reads: ExplanationRead, rc: ReadCtx): Promise<void> {
  const { built, request } = rc;
  const [storeId] = request.storeIds;
  const { productId } = request;
  if (storeId === undefined || productId === undefined) throw new Error("ST-01 needs one store and one product");
  const body = await orNotFound(rc, ReorderNotFoundError, reads.explain({ tenantId: rc.tenantId, context: rc.context, storeId, productId }));
  built.sources.push({ ns: "rex", asOf: body.asOf, readAt: rc.now(), complete: true, pagesRead: 1, rowsReturned: null });

  const at = (path: string): FactWriter => new FactWriter(built, "rex", storeId, `${productId}:${path}`);
  const facts = at("");
  putStock(facts, body);
  putPace(facts, body);
  markPace(built, body, body.paceChange === null);
  facts.plain("date", { "window.from": body.window.from, "window.to": body.window.to });
  facts.plain("count", {
    "askedButUnavailable.events": body.askedButUnavailable.events,
    "askedButUnavailable.quantityRequested": body.askedButUnavailable.quantityRequested,
  });
  body.causes.forEach((cause, i) => {
    at(`causes:${String(i)}:`).state("code", "cause", cause.code);
    at(`causes:${String(i)}:`).plain("quantity", { quantity: cause.quantity });
  });
  body.movements.forEach((movement, i) => {
    const row = at(`movements:${String(i)}:`);
    row.state("kind", "movement_kind", movement.kind);
    row.plain("quantity", { quantity: movement.quantity });
    row.plain("count", { count: movement.count });
  });
  if (body.paceChange !== null) {
    for (const part of ["last7Days", "previous21Days"] as const) at(`paceChange.${part}.`).plain("quantity", { ...body.paceChange[part] });
  }
  if (body.lastDelivery !== null) {
    facts.plain("time", { "lastDelivery.at": body.lastDelivery.at });
    facts.plain("quantity", { "lastDelivery.quantity": body.lastDelivery.quantity });
    facts.state("lastDelivery.source", "delivery_source", body.lastDelivery.source);
  }
  markStock(built, body.trust.salesLowerStock);
  built.notices.push("store_local_days");
  built.gaps.push("supplier_orders_and_lead_times_not_counted");
  if (body.trust.state !== "trusted") built.notices.push("figure_not_trusted");
}

const isTrusted = (row: { readonly trust: StockTrust }): boolean => row.trust.state === "trusted";

/** Whether a decimal text is above zero, read off its digits (the read never returns a negative suggestion). */
const isAboveZero = (quantity: string | null): boolean => quantity !== null && /[1-9]/.test(quantity);

async function readReorderPage(reads: ReorderRead, rc: ReadCtx): Promise<ConsoleReorderSuggestionList> {
  const { built } = rc;
  const list = await orNotFound(
    rc,
    ReorderNotFoundError,
    reads.list({
      tenantId: rc.tenantId,
      context: rc.context,
      storeId: rc.request.storeIds[0] ?? null,
      targetCoverDays: REORDER_TARGET_DEFAULT,
      leadTimeDays: 0,
      demandChangePercent: 0,
      limit: REORDER_LIMIT_MAX,
      cursor: null,
    }),
  );
  built.sources.push({ ns: "rsl", asOf: list.asOf, readAt: rc.now(), complete: list.nextCursor === null, pagesRead: 1, rowsReturned: list.rows.length });
  const facts = new FactWriter(built, "rsl", TENANT);
  facts.plain("time", { asOf: list.asOf });
  facts.plain("count", { targetCoverDays: list.targetCoverDays });
  if (list.nextCursor !== null) markTruncated(built);
  markStock(built, list.salesLowerStock);
  built.gaps.push("only_products_sold_or_in_stock");
  return list;
}

/** The first rows an answer lists, each written by `put`; more than that is a cut list. */
function putRows<T extends { readonly storeId: string; readonly productId: string }>(built: Built, ns: MstNs, rows: readonly T[], put: (facts: FactWriter, row: T) => void): void {
  if (rows.length > MST_LIST_ROWS) markTruncated(built);
  for (const row of rows.slice(0, MST_LIST_ROWS)) put(new FactWriter(built, ns, row.storeId, `${row.productId}:`), row);
}

/** The rows whose figure cannot be trusted, with the reason and nothing drawn from the figure. */
function putUntrusted(built: Built, rows: readonly ReorderSuggestion[]): void {
  const untrusted = rows.filter((row) => !isTrusted(row));
  if (untrusted.length > 0) built.notices.push("figure_not_trusted");
  putRows(built, "rsl", untrusted, putStock);
}

/** A trusted row for which no suggestion means "not known", not "nothing to order". */
const isPaceUnknown = (row: ReorderSuggestion): boolean =>
  row.coverState === "unknown" || row.coveredDays === 0 || (row.coverState === "no_recent_sales" && (row.unitMismatchLines > 0 || row.velocityMayUnderstate));

/** ST-02: the trusted rows with a suggested quantity, in the list's order; the others nothing can be said of, apart. */
export async function readToReorder(reads: ReorderRead, rc: ReadCtx): Promise<void> {
  const { built } = rc;
  const { rows } = await readReorderPage(reads, rc);
  const trusted = rows.filter(isTrusted);
  for (const row of trusted) markPace(built, row, row.shortHistory);
  const putFigures = (facts: FactWriter, row: ReorderSuggestion): void => {
    putStock(facts, row);
    putPace(facts, row);
  };
  putRows(built, "rsl", trusted.filter((row) => isAboveZero(row.suggestedQuantity)), (facts, row) => {
    putFigures(facts, row);
    facts.plain("quantity", { suggestedQuantity: row.suggestedQuantity });
  });
  putRows(built, "rsl", trusted.filter((row) => !isAboveZero(row.suggestedQuantity) && isPaceUnknown(row)), putFigures);
  putUntrusted(built, rows);
  built.notices.push("store_local_days");
  built.gaps.push("supplier_orders_and_lead_times_not_counted");
}

/** ST-04: the rows whose figure cannot be trusted. */
export async function readUntrusted(reads: ReorderRead, rc: ReadCtx): Promise<void> {
  putUntrusted(rc.built, (await readReorderPage(reads, rc)).rows);
}

/** ST-03: what is below its reorder level by the recorded figures, with the list's own counts. */
export async function readLowStock(reads: LowStockRead, rc: ReadCtx): Promise<void> {
  const { built } = rc;
  const input = { tenantId: rc.tenantId, context: rc.context, storeId: rc.request.storeIds[0] ?? null, limit: MST_LIST_ROWS };
  const list = await orNotFound(rc, LowStockNotFoundError, reads.list(input));
  built.sources.push({ ns: "lsl", asOf: list.asOf, readAt: rc.now(), complete: !list.truncated, pagesRead: 1, rowsReturned: list.items.length });
  const facts = new FactWriter(built, "lsl", TENANT);
  facts.plain("time", { asOf: list.asOf });
  facts.plain("count", {
    evaluatedCount: list.evaluatedCount,
    belowReorderCount: list.belowReorderCount,
    criticalCount: list.criticalCount,
    unknownOnHandCount: list.unknownOnHandCount,
    negativeOnHandCount: list.negativeOnHandCount,
  });
  if (list.truncated) markTruncated(built);
  putRows(built, "lsl", list.items, (row, item) => {
    putStock(row, item);
    row.plain("quantity", { reorderLevel: item.reorderLevel, criticalLevel: item.criticalLevel });
    row.state("band", "band", item.band);
  });
  // A product recorded below zero is not in the list's rows, only in its count.
  if (list.negativeOnHandCount > 0 || !list.items.every(isTrusted)) built.notices.push("figure_not_trusted");
  markStock(built, list.salesLowerStock);
  built.gaps.push("only_products_with_a_reorder_level", "trust_only_for_listed");
}
