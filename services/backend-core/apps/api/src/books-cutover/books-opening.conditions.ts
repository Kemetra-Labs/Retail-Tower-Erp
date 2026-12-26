/**
 * RTV-92 (RTV-31 slice 2b-2): what must hold before the opening balances of a tenant with a books start date are accepted
 * (`console-books-cutover.openapi.yaml` 1.5.0-draft, `OpeningUnmetCode`). Everything unmet is listed, not only the first.
 *
 * The start date's own `erp_document_exists` is not used: it looks at our records, where a sale stays posted for good
 * even after a person cancels it in ERPNext. Only ERPNext's own answer counts. A replacement of a failed batch is judged by
 * the look at its documents instead (`books-cutover.recovery.ts`), because ERPNext then holds opening documents of ours.
 */
import type { PoolClient } from "pg";

import { hasStockOnHand, stockEffectSwitches, transfersOnTheWayAt, type TransferOnTheWay } from "../inventory";
import { olderPurchases, olderReturnsWaiting, purchasePostedBefore, type OlderPurchases } from "../purchasing";
import { stockHoldingStoreProfiles } from "../stores";
import type { SubmitBooksCutoverBody } from "./books-cutover.query";
import { MAX_LISTED } from "./books-cutover.recovery";
import { scaled } from "./books-cutover.rules";
import { openingConnectorUnmet, storesUnmet } from "./books-start.conditions";
import type { BooksStartErpReader } from "./books-start.settings";

/** In the order they are reported (contract enum `OpeningUnmetCode`). */
export const OPENING_UNMET_CODES = [
  "start_day_not_begun",
  "store_unmapped",
  "store_time_zone_differs",
  "connector_not_single",
  "opening_kinds_not_accepted",
  "connector_update_needed",
  "erp_history_unknown",
  "erp_history_exists",
  "fiscal_year_unknown",
  "fiscal_year_missing",
  "sale_effects_on",
  "tracked_selling_on",
  "purchases_before_start",
  "transfers_on_the_way",
  "older_purchases_differ",
  "stock_on_hand",
  "older_return_waiting_approval",
] as const;

export type OpeningUnmetCode = (typeof OPENING_UNMET_CODES)[number];

/** Stock of a product in the receiving store's opening that is less than what was on the way to it. */
interface ShortStock {
  readonly storeId: string;
  readonly productId: string;
  readonly onTheWay: string;
  readonly opening: string;
}

/** RTV-127: how a payable of the file and the list of older unpaid invoices differ. */
interface OlderInvoiceDifference {
  readonly purchaseInvoiceId: string;
  /** Null when Retail Tower has no such open older invoice. */
  readonly supplierInvoiceNumber: string | null;
  /** `missing`: not in the file. `different`: in it with another supplier, date or amount. `not_open`: not on the list. */
  readonly problem: "missing" | "different" | "not_open";
  /** What is left of it, when it is on the list. */
  readonly outstandingAmount: string | null;
}

/** Contract `OpeningPreconditionDetails`. */
export interface OpeningPreconditionDetails {
  readonly unmet: OpeningUnmetCode[];
  /** The first days ERPNext has no fiscal year for: the start, or the date of an old debt. */
  readonly fiscalYearMissingDays: readonly string[];
  /** Every Transfer on the way at the start, when they were not named as they are. */
  readonly transfersOnTheWay: readonly TransferOnTheWay[];
  readonly shortStock: readonly ShortStock[];
  readonly olderInvoices: readonly OlderInvoiceDifference[];
  /** What "received, not billed" must be, when the file has another figure. */
  readonly receivedNotBilled: string | null;
}

/** The most Transfers a submit can name (`countedTransfers`), and so the most that are listed. */
export const MAX_TRANSFERS = 1000;

const QUANTITY_SCALE = 6;

/** The day has begun in the zone of every store that holds stock; without such a store, everywhere on Earth. */
async function startDayBegun(client: PoolClient, tenantId: string, startDate: string, now: Date): Promise<boolean> {
  const zones = (await stockHoldingStoreProfiles(client, tenantId, null)).map((s) => s.timezone);
  const r = await client.query<{ begun: boolean }>(
    `SELECT bool_and(($1::timestamptz AT TIME ZONE z)::date >= $2::date) AS begun FROM unnest($3::text[]) AS z`,
    [now, startDate, zones.length > 0 ? zones : ["Etc/GMT+12"]],
  );
  return r.rows[0]?.begun === true;
}

/** What does not depend on the file. `days`: the start, and at a submit the date of every old debt. */
export async function openingConditions(
  client: PoolClient,
  tenantId: string,
  input: { readonly startDate: string; readonly days: readonly string[]; readonly first: boolean; readonly now: Date },
  erpReader: BooksStartErpReader,
): Promise<{ readonly unmet: ReadonlySet<OpeningUnmetCode>; readonly fiscalYearMissingDays: readonly string[] }> {
  const found = new Set<OpeningUnmetCode>();
  if (!(await startDayBegun(client, tenantId, input.startDate, input.now))) found.add("start_day_not_begun");
  for (const code of await storesUnmet(client, tenantId)) if (code !== "no_stores") found.add(code);
  for (const code of await openingConnectorUnmet(client, tenantId)) found.add(code);
  const erp = await erpReader.read(client, tenantId, input.days);
  if (erp.emptyBooksCheck === false) found.add("connector_update_needed");
  if (input.first && erp.history === "unknown") found.add("erp_history_unknown");
  if (input.first && erp.history === "present") found.add("erp_history_exists");
  if (erp.fiscalYear === "unknown") found.add("fiscal_year_unknown");
  if (erp.fiscalYear === "missing") found.add("fiscal_year_missing");
  const switches = await stockEffectSwitches(client, tenantId);
  if (switches.saleEffects) found.add("sale_effects_on");
  if (switches.trackedSelling) found.add("tracked_selling_on");
  if (await purchasePostedBefore(client, tenantId, input.startDate)) found.add("purchases_before_start");
  return { unmet: found, fiscalYearMissingDays: erp.uncoveredDays };
}

export const inOrder = (found: ReadonlySet<OpeningUnmetCode>): OpeningUnmetCode[] =>
  OPENING_UNMET_CODES.filter((code) => found.has(code));

/**
 * The products of which the receiving store's opening holds less than was on the way to it, over all its Transfers. The
 * quantities are compared as they stand: "at least" is all that can be checked, and naming the Transfers makes the owner
 * look.
 */
function shortStockOf(transfers: readonly TransferOnTheWay[], stock: SubmitBooksCutoverBody["stock"]): ShortStock[] {
  const opening = new Map<string, string>(stock.flatMap((s) => s.lines.map((l) => [`${s.storeId}:${l.productId}`, l.quantity] as const)));
  const expected = new Map<string, { storeId: string; productId: string; quantity: bigint }>();
  for (const t of transfers) {
    for (const l of t.lines) {
      const key = `${t.destinationStoreId}:${l.productId}`;
      const sum = (expected.get(key)?.quantity ?? 0n) + scaled(l.quantity, QUANTITY_SCALE);
      expected.set(key, { storeId: t.destinationStoreId, productId: l.productId, quantity: sum });
    }
  }
  return [...expected]
    .filter(([key, e]) => scaled(opening.get(key) ?? "0", QUANTITY_SCALE) < e.quantity)
    .map(([key, e]) => ({ storeId: e.storeId, productId: e.productId, onTheWay: decimal(e.quantity), opening: opening.get(key) ?? "0" }));
}

/** A BigInt at `QUANTITY_SCALE` as a decimal string without trailing zeros. */
function decimal(value: bigint): string {
  const digits = value.toString().padStart(QUANTITY_SCALE + 1, "0");
  return `${digits.slice(0, -QUANTITY_SCALE)}.${digits.slice(-QUANTITY_SCALE)}`.replace(/\.?0+$/, "");
}

const AMOUNT_SCALE = 4;

/** Every older unpaid invoice exactly as it stands, and no payable naming any other. */
function olderInvoiceDifferences(list: OlderPurchases, payables: SubmitBooksCutoverBody["payables"]): OlderInvoiceDifference[] {
  const named = new Map(payables.flatMap((p) => (p.purchaseInvoiceId === undefined ? [] : [[p.purchaseInvoiceId, p] as const])));
  const out: OlderInvoiceDifference[] = [];
  for (const i of list.invoices) {
    const row = named.get(i.invoiceId);
    named.delete(i.invoiceId);
    const same =
      row !== undefined &&
      row.partyId === i.supplierId &&
      row.postingDate === i.invoiceDate &&
      scaled(row.outstandingAmount, AMOUNT_SCALE) === scaled(i.outstandingAmount, AMOUNT_SCALE);
    if (same) continue;
    out.push({
      purchaseInvoiceId: i.invoiceId,
      supplierInvoiceNumber: i.supplierInvoiceNumber,
      problem: row === undefined ? "missing" : "different",
      outstandingAmount: i.outstandingAmount,
    });
  }
  for (const id of named.keys()) {
    out.push({ purchaseInvoiceId: id, supplierInvoiceNumber: null, problem: "not_open", outstandingAmount: null });
  }
  return out;
}

/** Named exactly once each. `transfers` has no id twice. */
const sameIds = (transfers: readonly string[], named: readonly string[]): boolean =>
  named.length === transfers.length && transfers.every((id) => named.includes(id));

/** Everything unmet at a submit, or null. */
export async function openingRefusal(
  client: PoolClient,
  tenantId: string,
  input: { readonly startDate: string; readonly first: boolean; readonly now: Date; readonly body: SubmitBooksCutoverBody },
  erpReader: BooksStartErpReader,
): Promise<OpeningPreconditionDetails | null> {
  const { startDate, body } = input;
  const days = [...new Set([startDate, ...[...body.receivables, ...body.payables].map((r) => r.postingDate)])].sort();
  const { unmet, fiscalYearMissingDays } = await openingConditions(client, tenantId, { ...input, days }, erpReader);
  const transfers = await transfersOnTheWayAt(client, tenantId, startDate);
  const shortStock = shortStockOf(transfers, body.stock);
  const counted = sameIds(transfers.map((t) => t.transferId), body.countedTransfers ?? []);
  const found = new Set(unmet);
  if (!counted || shortStock.length > 0) found.add("transfers_on_the_way");
  const older = await olderPurchases(client, startDate);
  const olderInvoices = olderInvoiceDifferences(older, body.payables);
  const unbilledDiffers = scaled(body.receivedNotBilled ?? "0", AMOUNT_SCALE) !== scaled(older.receivedNotBilled, AMOUNT_SCALE);
  if (olderInvoices.length > 0 || unbilledDiffers) found.add("older_purchases_differ");
  if (body.nothingToOpen === true && (await hasStockOnHand(client, tenantId))) found.add("stock_on_hand");
  if (await olderReturnsWaiting(client, startDate)) found.add("older_return_waiting_approval");
  if (found.size === 0) return null;
  return {
    unmet: inOrder(found),
    fiscalYearMissingDays: fiscalYearMissingDays.slice(0, MAX_LISTED),
    transfersOnTheWay: counted ? [] : transfers.slice(0, MAX_TRANSFERS),
    shortStock: shortStock.slice(0, MAX_LISTED),
    olderInvoices: olderInvoices.slice(0, MAX_LISTED),
    receivedNotBilled: unbilledDiffers ? older.receivedNotBilled : null,
  };
}
