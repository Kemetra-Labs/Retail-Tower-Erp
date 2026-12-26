/**
 * RT-1702: the pure rules of an opening balance batch (`console-books-cutover.openapi.yaml` 1.1.0-draft): the checks
 * the body schema cannot express (400), the balance (422 `opening_batch_unbalanced`), and the split of each store's
 * lines into the `opening_stock` parts of the posting feed. Exact decimals on scaled BigInts, never a float.
 */
import type { SubmitBooksCutoverBody } from "./books-cutover.query";

/**
 * The most rows of one Stock Reconciliation or Journal Entry. ERPNext submits a larger one in a background job, so the
 * Connector could not check it right after (RTV-89).
 */
const MAX_ROWS = 100;
/** A store's lines go to ERPNext in parts of at most this many. The posting feed itself allows 500. */
export const PART_LINES = MAX_ROWS;
/** The most stock parts of one batch (the CHECK of migration 0158 and the feed's `stockParts`). */
const MAX_PARTS = 2000;

/** A rule the body broke; the controller answers 400 `validation_error` with `message`. */
export class OpeningBatchInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpeningBatchInvalidError";
  }
}

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/** A non-negative decimal string (already schema-checked) as a BigInt at `scale`; more digits than `scale` throw. */
export function scaled(value: string, scale: number): bigint {
  const m = DECIMAL.exec(value);
  if (!m || (m[2] ?? "").length > scale) throw new Error(`not a decimal at scale ${scale}: ${value}`);
  return BigInt(m[1]! + (m[2] ?? "").padEnd(scale, "0"));
}

const QTY_SCALE = 6;
const COST_SCALE = 4;
const AMOUNT_SCALE = 4;
/** quantity x unitCost is at scale 10; every other amount is lifted to it. */
const VALUE_SCALE = QTY_SCALE + COST_SCALE;
const LIFT = 10n ** BigInt(VALUE_SCALE - AMOUNT_SCALE);
/** The decimals ERPNext keeps for the value of a stock line. The Connector refuses a part when its site differs. */
const LINE_VALUE_DECIMALS = 2;

/** "Received, not billed" at the amount scale (a credit); 0 when there is none. */
const receivedNotBilled = (body: SubmitBooksCutoverBody): bigint =>
  body.receivedNotBilled === undefined ? 0n : scaled(body.receivedNotBilled, AMOUNT_SCALE);

/** `value` (scale 10, never negative) rounded to `LINE_VALUE_DECIMALS`, half to even, still at scale 10. */
function roundedLineValue(value: bigint): bigint {
  const unit = 10n ** BigInt(VALUE_SCALE - LINE_VALUE_DECIMALS);
  const down = value / unit;
  const twice = (value % unit) * 2n;
  const up = twice > unit || (twice === unit && down % 2n === 1n);
  return (up ? down + 1n : down) * unit;
}

/** Equal by value: "40" is "40.0". */
export const sameDecimal = (a: string, b: string): boolean => scaled(a, QTY_SCALE) === scaled(b, QTY_SCALE);

/**
 * Stock value + receivables - payables + Σ(debit - credit), at scale 10. The batch balances when it is zero: every
 * opening document posts against Temporary Opening, which must end at zero. ERPNext rounds the value of each stock line
 * (RTV-90: 0.335 x 1.00 is 0.34 there), so each is rounded here too; everything else is exact.
 */
export function batchImbalance(body: SubmitBooksCutoverBody): bigint {
  let total = 0n;
  for (const store of body.stock) {
    for (const line of store.lines) total += roundedLineValue(scaled(line.quantity, QTY_SCALE) * scaled(line.unitCost, COST_SCALE));
  }
  for (const r of body.receivables) total += scaled(r.outstandingAmount, AMOUNT_SCALE) * LIFT;
  for (const p of body.payables) total -= scaled(p.outstandingAmount, AMOUNT_SCALE) * LIFT;
  total -= receivedNotBilled(body) * LIFT;
  for (const j of body.journalLines) {
    total += (scaled(j.debit, AMOUNT_SCALE) - scaled(j.credit, AMOUNT_SCALE)) * LIFT;
  }
  return total;
}

/**
 * The latest calendar date anywhere (UTC+14). The contract's "today or earlier" is the merchant's today, and
 * Backend-Core keeps no tenant time zone, so a date that is today somewhere on Earth is accepted, a later one never.
 */
export function latestToday(now: Date): string {
  return new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);
}

function firstDuplicate(values: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const v of values) {
    if (seen.has(v)) return v;
    seen.add(v);
  }
  return null;
}

function checkStock(body: SubmitBooksCutoverBody): void {
  if (firstDuplicate(body.stock.map((s) => s.storeId)) !== null) {
    throw new OpeningBatchInvalidError("A store appears twice in stock.");
  }
  for (const store of body.stock) {
    if (firstDuplicate(store.lines.map((l) => l.productId)) !== null) {
      throw new OpeningBatchInvalidError("A product appears twice in one store's stock.");
    }
    for (const line of store.lines) {
      const zero = scaled(line.unitCost, COST_SCALE) === 0n;
      if (zero !== line.zeroCostConfirmed) {
        throw new OpeningBatchInvalidError("zeroCostConfirmed must be true exactly when unitCost is zero.");
      }
    }
  }
}

/** `kept`: the parts of the replaced batch that stay, whose lines are not in `stock` (RTV-90). */
export function checkPartCount(stock: SubmitBooksCutoverBody["stock"], kept: number): void {
  const parts = stock.reduce((n, s) => n + Math.ceil(s.lines.length / PART_LINES), kept);
  if (parts > MAX_PARTS) {
    throw new OpeningBatchInvalidError(`The stock needs ${parts} parts of ${PART_LINES} lines; a batch takes ${MAX_PARTS}.`);
  }
}

function checkInvoices(body: SubmitBooksCutoverBody): void {
  for (const row of [...body.receivables, ...body.payables]) {
    if (row.postingDate > body.cutoverDate) {
      throw new OpeningBatchInvalidError("An opening invoice's postingDate is after cutoverDate.");
    }
    // The Connector refuses it too, but only with the ledger, after the stock has posted.
    if (row.dueDate < row.postingDate) {
      throw new OpeningBatchInvalidError("An opening invoice's dueDate is before its postingDate.");
    }
  }
}

function checkJournal(body: SubmitBooksCutoverBody): void {
  for (const j of body.journalLines) {
    const debit = scaled(j.debit, AMOUNT_SCALE) > 0n;
    const credit = scaled(j.credit, AMOUNT_SCALE) > 0n;
    if (debit === credit) throw new OpeningBatchInvalidError("A journal line needs exactly one of debit and credit.");
  }
  // RTV-89: the lines post as one Journal Entry, with a row for "received, not billed" (RTV-127) when there is one, and
  // one more on Temporary Opening when they do not balance.
  const unbilled = receivedNotBilled(body);
  const net = body.journalLines.reduce((n, j) => n + scaled(j.debit, AMOUNT_SCALE) - scaled(j.credit, AMOUNT_SCALE), -unbilled);
  const rows = body.journalLines.length + (unbilled === 0n ? 0 : 1) + (net === 0n ? 0 : 1);
  if (rows > MAX_ROWS) {
    throw new OpeningBatchInvalidError(`The journal needs ${rows} rows in ERPNext; it posts at most ${MAX_ROWS} at once.`);
  }
}

/** RTV-81: with a recorded start date every opening debt is older than it: one dated on it would also post by itself. */
export function checkInvoicesBeforeStart(body: SubmitBooksCutoverBody, startDate: string): void {
  if ([...body.receivables, ...body.payables].some((row) => row.postingDate >= startDate)) {
    throw new OpeningBatchInvalidError("An opening invoice's postingDate must be before the books start date.");
  }
}

/** RTV-127: only a payable names a purchase invoice, and no invoice twice. */
function checkPurchaseInvoiceIds(body: SubmitBooksCutoverBody): void {
  if (body.receivables.some((r) => r.purchaseInvoiceId !== undefined)) {
    throw new OpeningBatchInvalidError("A receivable cannot name a purchase invoice.");
  }
  if (firstDuplicate(body.payables.flatMap((p) => (p.purchaseInvoiceId === undefined ? [] : [p.purchaseInvoiceId]))) !== null) {
    throw new OpeningBatchInvalidError("A purchase invoice is named by two payables.");
  }
}

/** Every 400 rule the schema cannot express, in contract order. Nothing is read from the database here. */
export function checkBatchRules(body: SubmitBooksCutoverBody, now: Date): void {
  if (body.cutoverDate > latestToday(now)) throw new OpeningBatchInvalidError("cutoverDate is in the future.");
  const empty =
    body.stock.length === 0 &&
    body.receivables.length === 0 &&
    body.payables.length === 0 &&
    body.journalLines.length === 0 &&
    body.receivedNotBilled === undefined;
  if (body.nothingToOpen === true) {
    if (!empty) throw new OpeningBatchInvalidError("nothingToOpen needs an empty batch.");
  } else if (empty) throw new OpeningBatchInvalidError("The batch has nothing in it.");
  checkPurchaseInvoiceIds(body);
  checkStock(body);
  checkPartCount(body.stock, 0);
  checkInvoices(body);
  checkJournal(body);
}

/** One `opening_stock` part before ids and references are attached: a store and up to `PART_LINES` of its lines. */
export interface StockPartPlan<L> {
  readonly storeId: string;
  readonly lines: readonly L[];
}

/** Each store's lines in order, cut into parts of at most `PART_LINES`; the batch order is the stores' order. */
export function planStockParts<L>(stock: ReadonlyArray<{ readonly storeId: string; readonly lines: readonly L[] }>): StockPartPlan<L>[] {
  const parts: StockPartPlan<L>[] = [];
  for (const store of stock) {
    for (let i = 0; i < store.lines.length; i += PART_LINES) {
      parts.push({ storeId: store.storeId, lines: store.lines.slice(i, i + PART_LINES) });
    }
  }
  return parts;
}
