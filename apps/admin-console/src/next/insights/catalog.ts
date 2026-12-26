import type { MessageKey } from "@/i18n";

/**
 * RT-1781 (RT-1748 plan, I1) the Insights home: what each card answers and where it opens. Pure: no
 * React, no gate function. A card shows when the shell offers its classic path
 * (`adapter.allowedPaths`, built from the navigator with each screen's own gate), so a card carries
 * exactly the classic screen's role rule and VNext adds no permission logic. No figures (no read).
 */
export type CardWhere = "insights" | "stock" | "books" | "classic";
export type CardGroup = "sales" | "books" | "review";

export interface InsightsCard {
  id: string;
  group: CardGroup;
  title: MessageKey;
  question: MessageKey;
  /** The classic path whose presence in `allowedPaths` decides whether the card shows. */
  gate: string;
  /** Where the card opens. */
  to: string;
  where: CardWhere;
}

export const INSIGHTS_CARDS: readonly InsightsCard[] = [
  {
    id: "daily",
    group: "sales",
    title: "salesDaily.title",
    question: "reports.item.daily.q",
    gate: "/sales-daily",
    to: "/next/insights/daily",
    where: "insights",
  },
  {
    id: "stores",
    group: "sales",
    title: "reports.item.byStore.title",
    question: "reports.item.byStore.q",
    gate: "/sales-by-store",
    to: "/next/insights/stores",
    where: "insights",
  },
  {
    id: "posting",
    group: "books",
    title: "reports.item.postingHealth.title",
    question: "reports.item.postingHealth.q",
    gate: "/erp-connection",
    to: "/next/insights/posting",
    where: "insights",
  },
  {
    id: "repair",
    group: "books",
    title: "reports.item.salesRepair.title",
    question: "reports.item.salesRepair.q",
    gate: "/sales-needing-repair",
    // RT-1750: the classic repair queue is retired for VNext Books › Repair.
    to: "/next/books/repair",
    where: "books",
  },
  {
    // RTV-156: no classic screen. Its reads are open to the roles of the cash differences entry.
    id: "day-close",
    group: "review",
    title: "dayClose.title",
    question: "dayClose.q",
    gate: "/cash-differences",
    to: "/next/insights/day-close",
    where: "insights",
  },
  {
    id: "shifts",
    group: "review",
    title: "reports.item.shiftVariance.title",
    question: "reports.item.shiftVariance.q",
    gate: "/shift-closes",
    to: "/shift-closes",
    where: "classic",
  },
  {
    id: "stock",
    group: "review",
    title: "reports.item.stockDiscrepancies.title",
    question: "reports.item.stockDiscrepancies.q",
    gate: "/stock-discrepancies",
    to: "/next/stock/diff",
    where: "stock",
  },
  {
    // RT-1835: no classic screen; `/lost-demand` is the navigator entry that carries its role rule.
    id: "lost-demand",
    group: "review",
    title: "lostDemand.title",
    question: "lostDemand.q",
    gate: "/lost-demand",
    to: "/next/insights/lost-demand",
    where: "insights",
  },
  {
    // RT-1838: no classic screen; `/cashier-exceptions` is the navigator entry that carries its role rule.
    id: "cashier-exceptions",
    group: "review",
    title: "cashierExceptions.title",
    question: "cashierExceptions.q",
    gate: "/cashier-exceptions",
    to: "/next/insights/cashier-exceptions",
    where: "insights",
  },
  {
    // RTV-144: no classic screen; `/cash-differences` is the navigator entry that carries its role rule.
    id: "cash-differences",
    group: "review",
    title: "cashDifferences.title",
    question: "cashDifferences.q",
    gate: "/cash-differences",
    to: "/next/insights/cash-differences",
    where: "insights",
  },
];

export const CARD_GROUPS: readonly CardGroup[] = ["sales", "books", "review"];

/** The cards this member may open, in home order. */
export function cardsFor(allowed: ReadonlySet<string>): InsightsCard[] {
  return INSIGHTS_CARDS.filter((card) => allowed.has(card.gate));
}

/** The Insights views; the home is always there for a member offered the workspace. */
export const INSIGHTS_VIEWS = [
  "home",
  "daily",
  "stores",
  "posting",
  "lost-demand",
  "cashier-exceptions",
  "cash-differences",
  "day-close",
] as const;
export type InsightsView = (typeof INSIGHTS_VIEWS)[number];

/** The view in the URL; none or an unknown one is the home. */
export function insightsViewOf(urlView: string | undefined): InsightsView {
  return (INSIGHTS_VIEWS as readonly string[]).includes(urlView ?? "")
    ? (urlView as InsightsView)
    : "home";
}

/** The classic path that gates each report view. */
export const VIEW_GATE: Readonly<Record<Exclude<InsightsView, "home">, string>> = {
  daily: "/sales-daily",
  stores: "/sales-by-store",
  posting: "/erp-connection",
  "lost-demand": "/lost-demand",
  "cashier-exceptions": "/cashier-exceptions",
  "cash-differences": "/cash-differences",
  "day-close": "/cash-differences",
};
