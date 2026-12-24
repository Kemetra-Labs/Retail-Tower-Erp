import type { Page } from "./fixtures";

/** RTV-54: one served explanation, for every spec that opens the "Why?" panel. */
const EXPLANATION = {
  storeStatus: "active",
  stockingUnit: "pcs",
  window: { from: "2026-09-25", to: "2026-10-22" },
  coveredDays: 28,
  unitsSold: "56.0000",
  velocityPerDay: "2.0000",
  velocityMayUnderstate: false,
  unitMismatchLines: 1,
  paceChange: {
    last7Days: { unitsSold: "28.0000", velocityPerDay: "4.0000" },
    previous21Days: { unitsSold: "28.0000", velocityPerDay: "1.3333" },
  },
  movements: [
    { kind: "sold", quantity: "-56.0000", count: 31 },
    { kind: "delivered", quantity: "24.0000", count: 1 },
    { kind: "transferred_out", quantity: "-6.0000", count: 2 },
  ],
  lastDelivery: { at: "2026-10-02T09:00:00Z", quantity: "24.0000", source: "supplier" },
  inboundInTransit: "4.0000",
  askedButUnavailable: { events: 2, quantityRequested: 3 },
  causes: [
    { code: "sold_more_than_received", quantity: "32.0000" },
    { code: "selling_faster", quantity: "18.6667" },
    { code: "transferred_out", quantity: "6.0000" },
  ],
  asOf: "2026-10-23T08:30:00Z",
  completeness: "received_only",
  gaps: ["terminals_may_hold_unsent_sales"],
};

/** The list row the panel is opened from: the panel must agree with it, as the server's does. */
interface ListRow {
  storeName: string;
  productName: string;
  sellableOnHand: string | null;
  trust: { state: string; reason: string | null };
  daysOfCover?: string | null;
}

/** Answers the explanation read for that row, with the row's own figure and trust. */
export async function mockStockWhy(page: Page, row: ListRow) {
  const trusted = row.trust.state === "trusted";
  await page.route(/\/api\/v1\/inventory\/reorder-suggestions\/[^/]+\/explanation\?/, (r) => {
    const url = new URL(r.request().url());
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...EXPLANATION,
        storeId: url.searchParams.get("store_id"),
        storeName: row.storeName,
        sellableOnHand: row.sellableOnHand,
        trust: row.trust,
        coverState: trusted ? "ok" : "unknown",
        daysOfCover: trusted ? (row.daysOfCover ?? "5.0") : null,
        productId: url.pathname.split("/").at(-2),
        productName: row.productName,
      }),
    });
  });
}
