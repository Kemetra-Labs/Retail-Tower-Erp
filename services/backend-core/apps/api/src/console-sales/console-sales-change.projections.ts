/**
 * RTV-145 — the pure assembly of the console sales change (`console-sales-change.openapi.yaml`).
 * No DB, no clock. Money stays exact: `numeric(19,4)` text in, BigInt ten-thousandths inside, and
 * quantities (`numeric(19,6)`) as BigInt millionths. Nothing is a JS number, converted between
 * currencies or added across currencies.
 */
import type { ProductCategoryName } from "../catalog";
import { compareCodeUnits } from "../common/compare-code-units";
import type { StoreSalesFactRow, StoreSalesLineRow } from "../sales";
import { divRoundHalfEven, ratio4 } from "./console-sales-by-store.projections";
import { formatDecimal4, parseDecimal4 } from "./console-sales-summary.projections";
import { addDays, type DateRange, type PeriodDays } from "./console-sales-change.query";

/** Under this many receipts in either period the change is not split. */
export const CHANGE_MIN_RECEIPTS = 30;
const PRODUCTS_MAX = 10;
const CATEGORIES_MAX = 5;

export interface Facts {
  readonly count: number;
  readonly total: string;
}
export interface PeriodFacts extends Facts {
  readonly averageSale: string | null;
}
export interface BothPeriods {
  readonly current: Facts;
  readonly previous: Facts;
}
export interface AmountChange {
  readonly currentAmount: string;
  readonly previousAmount: string;
  readonly change: string;
}
export interface Quantities {
  readonly unit: string;
  readonly currentQuantity: string;
  readonly previousQuantity: string;
  readonly currentAveragePrice: string | null;
  readonly previousAveragePrice: string | null;
}
export interface ProductChange extends AmountChange {
  readonly productRef: string;
  readonly name: string;
  readonly quantities: Quantities | null;
}
export interface CategoryChange extends AmountChange {
  readonly categoryRef: string | null;
  readonly name: string | null;
}
export type ChangeVerdict = "explained" | "no_notable_change" | "too_few_receipts" | "no_sales_in_a_period";

export interface CurrencyChange {
  readonly currencyCode: string;
  readonly current: PeriodFacts;
  readonly previous: PeriodFacts;
  readonly change: string;
  readonly changeRatio: string | null;
  readonly verdict: ChangeVerdict;
  readonly split: { readonly receiptsPart: string; readonly basketPart: string } | null;
  readonly voided: BothPeriods;
  readonly returns: BothPeriods;
  readonly legacyRefunds: BothPeriods;
  readonly days: ReadonlyArray<{
    readonly date: string;
    readonly previousDate: string;
    readonly current: Facts;
    readonly previous: Facts;
    readonly change: string;
  }>;
  readonly products: {
    readonly fell: readonly ProductChange[];
    readonly rose: readonly ProductChange[];
    readonly otherProducts: AmountChange;
    readonly withoutProduct: AmountChange;
    readonly notInLines: string;
  };
  readonly categories: { readonly fell: readonly CategoryChange[]; readonly rose: readonly CategoryChange[] };
}

export interface ConsoleSalesChange {
  readonly storeRef: string;
  readonly storeName: string;
  readonly storeTimezone: string;
  readonly periodDays: PeriodDays;
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly period: DateRange;
  readonly previous: DateRange;
  readonly comparable: boolean;
  readonly tillNotHeardFrom: boolean;
  readonly currencies: readonly CurrencyChange[];
}

interface Sum {
  count: number;
  total: bigint;
}

const factsOf = (s: Sum): Facts => ({ count: s.count, total: formatDecimal4(s.total) });

function periodFactsOf(s: Sum): PeriodFacts {
  return {
    ...factsOf(s),
    averageSale: s.count === 0 ? null : formatDecimal4(divRoundHalfEven(s.total, BigInt(s.count))),
  };
}

/** The rounding step of the split: two decimal places, finer only when a total is. */
function splitStep(a: bigint, b: bigint): bigint {
  if (a % 100n === 0n && b % 100n === 0n) return 100n;
  return a % 10n === 0n && b % 10n === 0n ? 10n : 1n;
}

const size = (v: bigint): bigint => (v < 0n ? -v : v);

/** The verdict and the split of `current - previous` into a receipts part and a basket part. */
export function splitChange(
  current: { count: number; total: bigint },
  previous: { count: number; total: bigint },
): { verdict: ChangeVerdict; receiptsPart: bigint | null; basketPart: bigint | null } {
  const none = { receiptsPart: null, basketPart: null };
  if (current.count === 0 || previous.count === 0) return { verdict: "no_sales_in_a_period", ...none };
  if (current.count < CHANGE_MIN_RECEIPTS || previous.count < CHANGE_MIN_RECEIPTS) {
    return { verdict: "too_few_receipts", ...none };
  }
  const change = current.total - previous.total;
  const step = splitStep(current.total, previous.total);
  const receiptsPart =
    divRoundHalfEven(BigInt(current.count - previous.count) * previous.total, BigInt(previous.count) * step) * step;
  const basketPart = change - receiptsPart;
  // Under 5% of the earlier period: |x| * 20 < S0. All zero is no change either.
  const small = (v: bigint): boolean => v === 0n || size(v) * 20n < previous.total;
  const verdict = [change, receiptsPart, basketPart].every(small) ? "no_notable_change" : "explained";
  return { verdict, receiptsPart, basketPart };
}

const amountChange = (current: bigint, previous: bigint): AmountChange => ({
  currentAmount: formatDecimal4(current),
  previousAmount: formatDecimal4(previous),
  change: formatDecimal4(current - previous),
});

const QUANTITY_UNIT = 1_000_000n;
const QUANTITY_RE = /^(\d+)(?:\.(\d{1,6}))?$/;

function parseQuantity(text: string): bigint {
  const m = QUANTITY_RE.exec(text);
  if (m === null) throw new Error(`sales change: not a numeric(19,6) quantity: ${JSON.stringify(text)}`);
  return BigInt(m[1]!) * QUANTITY_UNIT + BigInt((m[2] ?? "").padEnd(6, "0"));
}

const formatQuantity = (v: bigint): string => `${v / QUANTITY_UNIT}.${(v % QUANTITY_UNIT).toString().padStart(6, "0")}`;

/** Line amount (ten-thousandths) over quantity (millionths), as a four-digit money decimal. */
const averagePrice = (amount: bigint, quantity: bigint): string | null =>
  quantity === 0n ? null : formatDecimal4(divRoundHalfEven(amount * QUANTITY_UNIT, quantity));

interface ProductAcc {
  current: bigint;
  previous: bigint;
  currentQuantity: bigint;
  previousQuantity: bigint;
  readonly units: Set<string>;
  lineName: string;
}

interface Named extends AmountChange {
  readonly raw: bigint;
  readonly label: string;
  readonly ref: string;
}

/** The largest falls first, then the largest rises; ties by name, then reference. */
function movers<T extends Named>(rows: readonly T[], max: number): { fell: T[]; rose: T[] } {
  const tie = (a: T, b: T): number => compareCodeUnits(a.label, b.label) || compareCodeUnits(a.ref, b.ref);
  const byRaw = (sign: 1n | -1n) => (a: T, b: T) => {
    const d = (a.raw - b.raw) * sign;
    if (d === 0n) return tie(a, b);
    return d < 0n ? -1 : 1;
  };
  return {
    fell: rows.filter((r) => r.raw < 0n).sort(byRaw(1n)).slice(0, max),
    rose: rows.filter((r) => r.raw > 0n).sort(byRaw(-1n)).slice(0, max),
  };
}

function quantitiesOf(a: ProductAcc): Quantities | null {
  if (a.units.size !== 1) return null;
  return {
    unit: [...a.units][0]!,
    currentQuantity: formatQuantity(a.currentQuantity),
    previousQuantity: formatQuantity(a.previousQuantity),
    currentAveragePrice: averagePrice(a.current, a.currentQuantity),
    previousAveragePrice: averagePrice(a.previous, a.previousQuantity),
  };
}

function accumulate(lines: readonly StoreSalesLineRow[]): {
  byProduct: Map<string, ProductAcc>;
  without: { current: bigint; previous: bigint };
} {
  const byProduct = new Map<string, ProductAcc>();
  const without = { current: 0n, previous: 0n };
  for (const line of lines) {
    const amount = parseDecimal4(line.amount);
    const side = line.is_current ? "current" : "previous";
    if (line.product_ref === null) {
      without[side] += amount;
      continue;
    }
    let acc = byProduct.get(line.product_ref);
    if (!acc) {
      acc = {
        current: 0n,
        previous: 0n,
        currentQuantity: 0n,
        previousQuantity: 0n,
        units: new Set(),
        lineName: line.line_name,
      };
      byProduct.set(line.product_ref, acc);
    }
    acc[side] += amount;
    acc[`${side}Quantity`] += parseQuantity(line.quantity);
    acc.units.add(line.unit);
  }
  return { byProduct, without };
}

/** The products and categories of one currency; `change` is the change of the sale totals. */
function productsOf(
  lines: readonly StoreSalesLineRow[],
  catalog: ReadonlyMap<string, ProductCategoryName>,
  change: bigint,
): Pick<CurrencyChange, "products" | "categories"> {
  const { byProduct, without } = accumulate(lines);
  const all = [...byProduct].map(([ref, acc]) => {
    const label = catalog.get(ref)?.name ?? acc.lineName;
    return { ref, label, raw: acc.current - acc.previous, acc, ...amountChange(acc.current, acc.previous) };
  });
  const { fell, rose } = movers(all, PRODUCTS_MAX);
  const listed = new Set([...fell, ...rose].map((r) => r.ref));
  const wire = (r: (typeof all)[number]): ProductChange => ({
    productRef: r.ref,
    name: r.label,
    currentAmount: r.currentAmount,
    previousAmount: r.previousAmount,
    change: r.change,
    quantities: quantitiesOf(r.acc),
  });

  const other = { current: 0n, previous: 0n };
  const categories = new Map<string | null, { name: string | null; current: bigint; previous: bigint }>();
  let inLines = without.current - without.previous;
  for (const row of all) {
    inLines += row.raw;
    if (!listed.has(row.ref)) {
      other.current += row.acc.current;
      other.previous += row.acc.previous;
    }
    const product = catalog.get(row.ref);
    const key = product?.category_ref ?? null;
    const category = categories.get(key) ?? { name: product?.category_name ?? null, current: 0n, previous: 0n };
    category.current += row.acc.current;
    category.previous += row.acc.previous;
    categories.set(key, category);
  }
  const categoryRows = [...categories].map(([ref, c]) => ({
    ref: ref ?? "",
    label: c.name ?? "",
    raw: c.current - c.previous,
    categoryRef: ref,
    name: c.name,
    ...amountChange(c.current, c.previous),
  }));
  const categoryMovers = movers(categoryRows, CATEGORIES_MAX);
  const wireCategory = (r: (typeof categoryRows)[number]): CategoryChange => ({
    categoryRef: r.categoryRef,
    name: r.name,
    currentAmount: r.currentAmount,
    previousAmount: r.previousAmount,
    change: r.change,
  });

  return {
    products: {
      fell: fell.map(wire),
      rose: rose.map(wire),
      otherProducts: amountChange(other.current, other.previous),
      withoutProduct: amountChange(without.current, without.previous),
      notInLines: formatDecimal4(change - inLines),
    },
    categories: { fell: categoryMovers.fell.map(wireCategory), rose: categoryMovers.rose.map(wireCategory) },
  };
}

export interface AssembleSalesChangeInput {
  readonly storeRef: string;
  readonly storeName: string;
  readonly storeTimezone: string;
  readonly periodDays: PeriodDays;
  readonly asOf: string;
  readonly period: DateRange;
  readonly previous: DateRange;
  /** The store's first received sale's business date; null with none. */
  readonly firstSaleDate: string | null;
  readonly tillNotHeardFrom: boolean;
  readonly facts: readonly StoreSalesFactRow[];
  readonly lines: readonly StoreSalesLineRow[];
  readonly products: readonly ProductCategoryName[];
}

function currencyChange(
  currencyCode: string,
  input: AssembleSalesChangeInput,
  catalog: ReadonlyMap<string, ProductCategoryName>,
): CurrencyChange {
  const byDate = new Map<string, Sum>();
  for (const f of input.facts) {
    if (f.currency_code !== currencyCode) continue;
    byDate.set(`${f.kind}:${f.business_date}`, { count: f.n, total: parseDecimal4(f.amount) });
  }
  const day = (kind: StoreSalesFactRow["kind"], date: string): Sum => byDate.get(`${kind}:${date}`) ?? { count: 0, total: 0n };
  const over = (kind: StoreSalesFactRow["kind"], range: DateRange): Sum => {
    const sum: Sum = { count: 0, total: 0n };
    for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
      const d = day(kind, date);
      sum.count += d.count;
      sum.total += d.total;
    }
    return sum;
  };
  const both = (kind: StoreSalesFactRow["kind"]): BothPeriods => ({
    current: factsOf(over(kind, input.period)),
    previous: factsOf(over(kind, input.previous)),
  });

  const current = over("sale", input.period);
  const previous = over("sale", input.previous);
  const change = current.total - previous.total;
  const { verdict, receiptsPart, basketPart } = splitChange(current, previous);

  const days = Array.from({ length: input.periodDays }, (_, i) => {
    const date = addDays(input.period.from, i);
    const previousDate = addDays(input.previous.from, i);
    const now = day("sale", date);
    const before = day("sale", previousDate);
    return { date, previousDate, current: factsOf(now), previous: factsOf(before), change: formatDecimal4(now.total - before.total) };
  });

  return {
    currencyCode,
    current: periodFactsOf(current),
    previous: periodFactsOf(previous),
    change: formatDecimal4(change),
    changeRatio: ratio4(change, previous.total),
    verdict,
    split:
      receiptsPart === null || basketPart === null
        ? null
        : { receiptsPart: formatDecimal4(receiptsPart), basketPart: formatDecimal4(basketPart) },
    voided: both("voided"),
    returns: both("return"),
    legacyRefunds: both("refund"),
    days,
    ...productsOf(
      input.lines.filter((l) => l.currency_code === currencyCode),
      catalog,
      change,
    ),
  };
}

export function assembleSalesChange(input: AssembleSalesChangeInput): ConsoleSalesChange {
  // Two full periods: the store had sold by the first date of the earlier one.
  const comparable = input.firstSaleDate !== null && input.firstSaleDate <= input.previous.from;
  const codes = comparable ? [...new Set(input.facts.map((f) => f.currency_code))].sort(compareCodeUnits) : [];
  const catalog = new Map(input.products.map((p) => [p.product_ref, p]));
  return {
    storeRef: input.storeRef,
    storeName: input.storeName,
    storeTimezone: input.storeTimezone,
    periodDays: input.periodDays,
    asOf: input.asOf,
    completeness: "received_only",
    period: input.period,
    previous: input.previous,
    comparable,
    tillNotHeardFrom: input.tillNotHeardFrom,
    currencies: codes.map((code) => currencyChange(code, input, catalog)),
  };
}
