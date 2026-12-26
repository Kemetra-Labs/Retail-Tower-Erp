/**
 * RT-1704 pure CSV helpers for the owner's opening balances. No React, no
 * fetch. They read the files the accountant prepares (opening stock, the
 * receivable and payable invoices, the opening Trial Balance) into the
 * contract's request rows and check each row against the contract's own
 * shapes, so the preview names every bad row before anything is sent.
 * Backend-Core still checks everything again (parties, mappings, the
 * Connector, the balance); these checks only spare a round trip.
 *
 * RT-399: errors carry catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import type { SubmitBooksCutoverBody } from "@/lib/books-cutover-queries";

type StockInput = SubmitBooksCutoverBody["stock"][number];
type StockLine = StockInput["lines"][number];
export type OpeningInvoice = SubmitBooksCutoverBody["receivables"][number];
export type JournalLine = SubmitBooksCutoverBody["journalLines"][number];

// --- The contract's shapes -------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUANTITY = /^(?!0+(?:\.0+)?$)\d{1,13}(\.\d{1,6})?$/;
const NON_NEGATIVE = /^\d{1,15}(\.\d{1,4})?$/;
const POSITIVE = /^(?!0+(?:\.0+)?$)\d{1,15}(\.\d{1,4})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const LIMITS = { stores: 200, linesPerStore: 5000, invoices: 1000, journal: 100 } as const;

/** A calendar date as the contract writes it (`YYYY-MM-DD`), and a real one. */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value) && !value.startsWith("0000")
  );
}

// --- CSV --------------------------------------------------------------------------

interface CsvState {
  rows: CsvRecord[];
  row: string[];
  field: string;
  quoted: boolean;
  /** The physical line being read, and the one the current record started on. */
  line: number;
  start: number;
}

/** One record and the physical line it starts on (1-based). */
interface CsvRecord {
  line: number;
  cells: string[];
}

function endField(st: CsvState): void {
  st.row.push(st.field);
  st.field = "";
}

function endRow(st: CsvState): void {
  endField(st);
  st.rows.push({ line: st.start, cells: st.row });
  st.row = [];
  st.start = st.line + 1;
}

/** One character inside a quoted field; answers how many extra characters it consumed. */
function quotedChar(st: CsvState, c: string, next: string | undefined): number {
  if (c === "\n" || (c === "\r" && next !== "\n")) st.line += 1;
  if (c !== '"') st.field += c;
  else if (next === '"') {
    st.field += '"';
    return 1;
  } else st.quoted = false;
  return 0;
}

/** One character outside quotes; answers how many extra characters it consumed. */
function plainChar(st: CsvState, c: string, next: string | undefined): number {
  if (c === '"') st.quoted = true;
  else if (c === ",") endField(st);
  else if (c === "\n" || c === "\r") {
    endRow(st);
    st.line += 1;
    return c === "\r" && next === "\n" ? 1 : 0;
  } else st.field += c;
  return 0;
}

/**
 * RFC 4180 records with the physical line each starts on: quoted fields
 * (which may span lines), doubled quotes, CRLF or LF; a leading BOM and
 * blank lines are dropped.
 */
function parseCsvRecords(text: string): CsvRecord[] {
  const st: CsvState = { rows: [], row: [], field: "", quoted: false, line: 1, start: 1 };
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i] as string;
    i += st.quoted ? quotedChar(st, c, src[i + 1]) : plainChar(st, c, src[i + 1]);
  }
  endRow(st);
  return st.rows.filter((r) => r.cells.some((f) => f.trim() !== ""));
}

/** The cells of each record of `parseCsvRecords`. */
export function parseCsv(text: string): string[][] {
  return parseCsvRecords(text).map((r) => r.cells);
}

/** One problem with one row (`line` is the line in the file, the header being line 1). */
export interface RowError {
  line: number;
  column?: string;
  key: MessageKey;
}

export interface Parsed<T> {
  rows: T[];
  errors: RowError[];
}

type Row = Readonly<Record<string, string>>;

/** The data rows keyed by header name (trimmed, lower case), with each row's line in the file. */
function records(text: string, required: readonly string[]): Parsed<{ line: number; r: Row }> {
  const [header, ...data] = parseCsvRecords(text);
  if (!header) return { rows: [], errors: [{ line: 1, key: "booksCutover.csv.empty" }] };
  const names = header.cells.map((h) => h.trim().toLowerCase());
  // A repeated column would let one value silently replace another.
  const repeated = [...new Set(names.filter((n, i) => n !== "" && names.indexOf(n) !== i))];
  if (repeated.length > 0) {
    return {
      rows: [],
      errors: repeated.map((column) => ({
        line: header.line,
        column,
        key: "booksCutover.csv.duplicateColumn",
      })),
    };
  }
  const missing = required.filter((c) => !names.includes(c));
  if (missing.length > 0) {
    return {
      rows: [],
      errors: missing.map((column) => ({
        line: header.line,
        column,
        key: "booksCutover.csv.missingColumn",
      })),
    };
  }
  if (data.length === 0) {
    return { rows: [], errors: [{ line: header.line + 1, key: "booksCutover.csv.empty" }] };
  }
  const rows = data.map(({ line, cells }) => {
    const r: Record<string, string> = {};
    names.forEach((name, j) => {
      r[name] = (cells[j] ?? "").trim();
    });
    return { line, r };
  });
  return { rows, errors: [] };
}

/** Record `key` for that column unless `ok`; answers `ok`. */
function check(
  errors: RowError[],
  line: number,
  column: string,
  ok: boolean,
  key: MessageKey,
): boolean {
  if (!ok) errors.push({ line, column, key });
  return ok;
}

// --- Opening stock ------------------------------------------------------------------

export const STOCK_COLUMNS = ["store_id", "product_id", "quantity", "unit", "unit_cost"] as const;

export interface ParsedStock extends Parsed<StockInput> {
  /** Lines with a zero unit cost: each needs the owner's explicit confirmation. */
  zeroCostLines: number;
}

function stockLine(line: number, r: Row, errors: RowError[]): StockLine | undefined {
  const before = errors.length;
  check(errors, line, "store_id", UUID.test(r.store_id ?? ""), "booksCutover.csv.badId");
  check(errors, line, "product_id", UUID.test(r.product_id ?? ""), "booksCutover.csv.badId");
  check(errors, line, "quantity", QUANTITY.test(r.quantity ?? ""), "booksCutover.csv.badQuantity");
  const unit = r.unit ?? "";
  check(errors, line, "unit", unit.length >= 1 && unit.length <= 32, "booksCutover.csv.badUnit");
  check(
    errors,
    line,
    "unit_cost",
    NON_NEGATIVE.test(r.unit_cost ?? ""),
    "booksCutover.csv.badAmount",
  );
  if (errors.length > before) return undefined;
  return {
    productId: (r.product_id as string).toLowerCase(),
    quantity: r.quantity as string,
    unit,
    unitCost: r.unit_cost as string,
    zeroCostConfirmed: false,
  };
}

/**
 * Opening stock: one row per product counted in a store
 * (`store_id,product_id,quantity,unit,unit_cost`), grouped per store. A
 * product counted twice in one store is an error, as the server says.
 */
export function parseStock(text: string): ParsedStock {
  const base = records(text, STOCK_COLUMNS);
  const errors = [...base.errors];
  const stores = new Map<string, StockLine[]>();
  const seen = new Set<string>();
  for (const { line, r } of base.rows) {
    const parsed = stockLine(line, r, errors);
    if (!parsed) continue;
    const storeId = (r.store_id as string).toLowerCase();
    const pair = `${storeId}|${parsed.productId}`;
    if (!check(errors, line, "product_id", !seen.has(pair), "booksCutover.csv.duplicateProduct")) {
      continue;
    }
    seen.add(pair);
    const lines = stores.get(storeId) ?? [];
    lines.push(parsed);
    stores.set(storeId, lines);
  }
  const rows = [...stores].map(([storeId, lines]) => ({ storeId, lines }));
  if (rows.length > LIMITS.stores) errors.push({ line: 1, key: "booksCutover.csv.tooManyStores" });
  if (rows.some((s) => s.lines.length > LIMITS.linesPerStore)) {
    errors.push({ line: 1, key: "booksCutover.csv.tooManyLines" });
  }
  const zeroCostLines = rows.reduce(
    (n, s) => n + s.lines.filter((l) => isZero(l.unitCost)).length,
    0,
  );
  return { rows, errors, zeroCostLines };
}

// --- Receivables and payables -----------------------------------------------------

export const INVOICE_COLUMNS = [
  "party_id",
  "invoice_number",
  "posting_date",
  "due_date",
  "outstanding_amount",
] as const;

/** `beforeIt`: the tenant has a books start date, so an invoice of the cutover day itself is refused too. */
export interface LastInvoiceDay {
  cutoverDate: string;
  beforeIt: boolean;
}

function invoiceRow(line: number, r: Row, last: LastInvoiceDay, errors: RowError[]) {
  const before = errors.length;
  const number = r.invoice_number ?? "";
  const posting = r.posting_date ?? "";
  check(errors, line, "party_id", UUID.test(r.party_id ?? ""), "booksCutover.csv.badId");
  check(
    errors,
    line,
    "invoice_number",
    number.length >= 1 && number.length <= 140,
    "booksCutover.csv.badText",
  );
  if (check(errors, line, "posting_date", isIsoDate(posting), "booksCutover.csv.badDate")) {
    const { cutoverDate, beforeIt } = last;
    const early = beforeIt ? posting < cutoverDate : posting <= cutoverDate;
    check(
      errors,
      line,
      "posting_date",
      !isIsoDate(cutoverDate) || early,
      beforeIt ? "booksCutover.csv.fromStart" : "booksCutover.csv.afterCutover",
    );
  }
  const due = r.due_date ?? "";
  if (check(errors, line, "due_date", isIsoDate(due), "booksCutover.csv.badDate")) {
    const early = isIsoDate(posting) && due < posting;
    check(errors, line, "due_date", !early, "booksCutover.csv.dueBeforePosting");
  }
  check(
    errors,
    line,
    "outstanding_amount",
    POSITIVE.test(r.outstanding_amount ?? ""),
    "booksCutover.csv.badPositive",
  );
  if (errors.length > before) return undefined;
  return {
    partyId: (r.party_id as string).toLowerCase(),
    legacyInvoiceNumber: number,
    postingDate: posting,
    dueDate: due,
    outstandingAmount: r.outstanding_amount as string,
  };
}

/**
 * Open customer (receivables) or supplier (payables) invoices at the cutover
 * (`party_id,invoice_number,posting_date,due_date,outstanding_amount`). An
 * invoice dated after the cutover date is an error, as the server says; with a
 * books start date one dated on it is an error too.
 */
export function parseInvoices(text: string, last: LastInvoiceDay): Parsed<OpeningInvoice> {
  const base = records(text, INVOICE_COLUMNS);
  const errors = [...base.errors];
  const rows: OpeningInvoice[] = [];
  for (const { line, r } of base.rows) {
    const parsed = invoiceRow(line, r, last, errors);
    if (parsed) rows.push(parsed);
  }
  if (rows.length > LIMITS.invoices) errors.push({ line: 1, key: "booksCutover.csv.tooManyRows" });
  return { rows, errors };
}

// --- Opening Trial Balance -------------------------------------------------------

export const JOURNAL_COLUMNS = ["account", "debit", "credit"] as const;

/** An empty side reads as zero, so the accountant may leave the other column blank. */
function side(value: string | undefined): string {
  return value === undefined || value === "" ? "0" : value;
}

function journalRow(line: number, r: Row, errors: RowError[]): JournalLine | undefined {
  const before = errors.length;
  const account = r.account ?? "";
  const debit = side(r.debit);
  const credit = side(r.credit);
  check(
    errors,
    line,
    "account",
    account.length >= 1 && account.length <= 140,
    "booksCutover.csv.badText",
  );
  const shapes =
    check(errors, line, "debit", NON_NEGATIVE.test(debit), "booksCutover.csv.badAmount") &&
    check(errors, line, "credit", NON_NEGATIVE.test(credit), "booksCutover.csv.badAmount");
  if (shapes) {
    check(errors, line, "debit", isZero(debit) !== isZero(credit), "booksCutover.csv.oneSide");
  }
  if (errors.length > before) return undefined;
  // The contract writes the empty side as "0" and the other as a positive amount.
  return isZero(debit)
    ? { accountRef: account, debit: "0", credit }
    : { accountRef: account, debit, credit: "0" };
}

/**
 * The accountant's opening Trial Balance for everything that is not stock,
 * receivables or payables (`account,debit,credit`): exactly one side of each
 * line is above zero.
 */
export function parseJournal(text: string): Parsed<JournalLine> {
  const base = records(text, JOURNAL_COLUMNS);
  const errors = [...base.errors];
  const rows: JournalLine[] = [];
  for (const { line, r } of base.rows) {
    const parsed = journalRow(line, r, errors);
    if (parsed) rows.push(parsed);
  }
  // ERPNext holds one more row when the sides differ (Temporary Opening takes the rest).
  if (journalRowsInErpnext(rows) > LIMITS.journal) {
    errors.push({ line: 1, key: "booksCutover.csv.tooManyJournalRows" });
  }
  return { rows, errors };
}

// --- Exact decimal arithmetic (never a float) ------------------------------------

/** Every amount is held at 10 decimal places: a quantity (6) times a unit cost (4). */
const SCALE = 10;

function scaled(value: string, places = SCALE): bigint {
  const [int = "0", frac = ""] = value.split(".");
  return BigInt(int + frac.padEnd(places, "0").slice(0, places));
}

/** The rows ERPNext would hold: the lines, the older goods not billed, and the difference. */
export function journalRowsInErpnext(rows: readonly JournalLine[], unbilled = "0"): number {
  const credit = scaled(unbilled);
  return rows.length + (credit === 0n ? 0 : 1) + (journalNet(rows) - credit === 0n ? 0 : 1);
}

function journalNet(rows: readonly JournalLine[]): bigint {
  return rows.reduce((n, l) => n + scaled(l.debit) - scaled(l.credit), 0n);
}

/** A stock line's value as ERPNext books it and the server adds it up: 2 decimals, half to even. */
function lineValue(line: StockLine): bigint {
  const cent = 10n ** BigInt(SCALE - 2);
  const exact = scaled(line.quantity, 6) * scaled(line.unitCost, 4);
  const cents = exact / cent;
  const twice = (exact % cent) * 2n;
  const up = twice > cent || (twice === cent && cents % 2n === 1n);
  return (up ? cents + 1n : cents) * cent;
}

function isZero(value: string): boolean {
  return /^0+(\.0+)?$/.test(value);
}

/** A scale-10 integer as a plain decimal string with 4 places, rounded half away from zero. */
function toAmount(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const unit = 10n ** BigInt(SCALE - 4);
  const rounded = (abs + unit / 2n) / unit;
  const text = rounded.toString().padStart(5, "0");
  const out = `${text.slice(0, -4)}.${text.slice(-4)}`;
  return negative && rounded !== 0n ? `-${out}` : out;
}

export interface BatchTotals {
  stock: string;
  receivables: string;
  payables: string;
  journal: string;
  /** Older goods received and not billed yet (RTV-127), a credit like a payable. */
  unbilled: string;
  /** stock + receivables − payables − unbilled + (debits − credits), exact; balanced when zero. */
  difference: string;
  balanced: boolean;
}

/** The balance the server checks, for the preview: each stock line rounded first, then exact. */
export function batchTotals(
  stock: readonly StockInput[],
  receivables: readonly OpeningInvoice[],
  payables: readonly OpeningInvoice[],
  journal: readonly JournalLine[],
  receivedNotBilled = "0",
): BatchTotals {
  const stockValue = stock.flatMap((s) => s.lines).reduce((sum, l) => sum + lineValue(l), 0n);
  const sum = (rows: readonly OpeningInvoice[]) =>
    rows.reduce((n, r) => n + scaled(r.outstandingAmount), 0n);
  const ar = sum(receivables);
  const ap = sum(payables);
  const net = journalNet(journal);
  const unbilled = scaled(receivedNotBilled);
  const difference = stockValue + ar - ap - unbilled + net;
  return {
    stock: toAmount(stockValue),
    receivables: toAmount(ar),
    payables: toAmount(ap),
    journal: toAmount(net),
    unbilled: toAmount(unbilled),
    difference: toAmount(difference),
    balanced: difference === 0n,
  };
}

/** Every stock line with a zero cost, marked as confirmed by the owner. */
export function confirmZeroCosts(stock: readonly StockInput[]): StockInput[] {
  return stock.map((s) => ({
    storeId: s.storeId,
    lines: s.lines.map((l) => ({ ...l, zeroCostConfirmed: isZero(l.unitCost) })),
  }));
}
