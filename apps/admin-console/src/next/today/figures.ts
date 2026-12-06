import type { SalesKpis } from "@/attention/gates";
import { addDays } from "@/attention/gates";
/**
 * RT-1721 pure derivations of the Today figures from the one sales-summary read (RT-1719 data map,
 * section 4). No React, no fetch. Every figure is the contract's own or a named exact derivation:
 *
 * - "of last <weekday>'s full day": today so far against the same weekday one week back, a FULL day.
 *   It is a share, never a red or green delta (a partial day against a full one would mislead);
 * - the 14-day trend: 13 completed business days plus today, drawn open;
 * - average receipt: one currency's total divided by the receipt count, to two decimals.
 *
 * A date the read lacks is unknown (null), never zero. Money is exact decimal strings; floats are
 * used only to size bars and to name a percentage.
 */
import {
  type GlanceDay,
  type PostingSplit,
  glanceDay,
  postingSplit,
  scaled,
  totalIn,
} from "@/attention/glanceLogic";
import type { SalesSummary } from "@/lib/sales-summary-queries";

export const TREND_COMPLETED_DAYS = 13;

type Day = SalesSummary["scopeTotals"]["days"][number];
type StoreSummary = SalesSummary["stores"][number];

function kpisOn(days: readonly Day[], date: string): SalesKpis | null {
  return days.find((d) => d.businessDate === date)?.kpis ?? null;
}

/** `a / b` as a whole percentage; null without a positive whole. Exact integer arithmetic. */
export function percentOf(a: string, b: string): number | null {
  const scale = Math.max(a.split(".")[1]?.length ?? 0, b.split(".")[1]?.length ?? 0);
  const x = scaled(a, scale);
  const y = scaled(b, scale);
  if (y <= 0n) return null;
  return Number((x * 100n + y / 2n) / y);
}

/** An exact decimal total divided by a count, to two decimals (half up); null for a zero count. */
export function averageOf(total: string, count: number): string | null {
  if (count <= 0) return null;
  const scale = total.split(".")[1]?.length ?? 0;
  const x = scaled(total, scale);
  const unit = 10n ** BigInt(scale);
  const n = BigInt(count);
  const cents = (x * 200n + unit * n) / (2n * unit * n);
  const s = cents.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

export interface CurrencyLine {
  code: string;
  total: string;
  /** The same weekday one week back, a full day; null when the read lacks it. */
  reference: string | null;
  /** Today so far as a share of that full day; null without a positive reference. */
  percent: number | null;
  average: string | null;
}

export interface TrendPoint {
  date: string;
  /** Total in the trend's currency; null when the read lacks the date. */
  total: string | null;
  today: boolean;
  /** The same weekday as today (last week's), highlighted. */
  sameWeekday: boolean;
}

export type TodayFigures =
  | {
      state: "ready";
      date: string;
      referenceDate: string;
      /** One line per currency (the contract lists a currency only when it has a fact). */
      lines: CurrencyLine[];
      receipts: number | null;
      posting: PostingSplit | null;
      trend: { currency: string | null; points: TrendPoint[] };
    }
  /** Stores on different business days, or a further page of stores: no one "today". */
  | { state: "mixed" }
  | { state: "none" };

function daysOf(summary: SalesSummary): readonly Day[] {
  return summary.scope === "store" ? (summary.stores[0]?.days ?? []) : summary.scopeTotals.days;
}

export function todayFromSummary(summary: SalesSummary): TodayFigures {
  const glance: GlanceDay = glanceDay(summary);
  if (glance.state !== "ready") return { state: glance.state };
  const days = daysOf(summary);
  const referenceDate = addDays(glance.date, -7);
  const reference = kpisOn(days, referenceDate);
  const today = glance.today;
  const codes = [...new Set((today?.receivedSales.byCurrency ?? []).map((c) => c.currencyCode))];
  const receipts = today ? today.receivedSales.count : null;
  const lines: CurrencyLine[] = codes.map((code) => {
    const total = totalIn((today as SalesKpis).receivedSales, code);
    const ref = reference ? totalIn(reference.receivedSales, code) : null;
    return {
      code,
      total,
      reference: ref,
      percent: ref === null ? null : percentOf(total, ref),
      average: codes.length === 1 && receipts ? averageOf(total, receipts) : null,
    };
  });
  const currency =
    codes[0] ?? days.flatMap((d) => d.kpis.receivedSales.byCurrency)[0]?.currencyCode ?? null;
  const points: TrendPoint[] = [];
  for (let i = TREND_COMPLETED_DAYS; i >= 0; i--) {
    const date = addDays(glance.date, -i);
    const kpis = kpisOn(days, date);
    points.push({
      date,
      total: kpis && currency ? totalIn(kpis.receivedSales, currency) : null,
      today: i === 0,
      sameWeekday: i === 7,
    });
  }
  return {
    state: "ready",
    date: glance.date,
    referenceDate,
    lines,
    receipts,
    posting: today ? postingSplit(today) : null,
    trend: { currency, points },
  };
}

// --- Per store (the Stores now rows) -------------------------------------------------------

export interface StoreFigures {
  storeRef: string;
  date: string;
  lines: { code: string; total: string; reference: string | null }[];
  receipts: number | null;
  /** Failed posting over the read window (rangeTotals), the "Needs you" row's own basis. */
  failedInWindow: number;
}

export function storeFigures(store: StoreSummary): StoreFigures {
  const today = kpisOn(store.days, store.currentBusinessDate);
  const reference = kpisOn(store.days, addDays(store.currentBusinessDate, -7));
  return {
    storeRef: store.storeRef,
    date: store.currentBusinessDate,
    lines: (today?.receivedSales.byCurrency ?? []).map((c) => ({
      code: c.currencyCode,
      total: c.total,
      reference: reference ? totalIn(reference.receivedSales, c.currencyCode) : null,
    })),
    receipts: today ? today.receivedSales.count : null,
    failedInWindow: store.rangeTotals.erpPosting.failed,
  };
}
