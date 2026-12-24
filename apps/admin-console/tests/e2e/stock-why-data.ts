import type { Page } from "./fixtures";

/** RTV-54: one served explanation, for every spec that opens the "Why?" panel. */
const EXPLANATION = {
  storeStatus: "active",
  stockingUnit: "pcs",
  sellableOnHand: "10.0000",
  trust: {
    state: "not_trusted",
    reason: "sales_waiting_on_till",
    salesLowerStock: true,
    lastCountedAt: "2026-10-10T08:00:00Z",
  },
  coverState: "unknown",
  daysOfCover: null,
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

/** Answers the explanation read for any product, as the store and product asked about. */
export async function mockStockWhy(page: Page, names: { store: string; product: string }) {
  await page.route(/\/api\/v1\/inventory\/reorder-suggestions\/[^/]+\/explanation\?/, (r) => {
    const url = new URL(r.request().url());
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...EXPLANATION,
        storeId: url.searchParams.get("store_id"),
        storeName: names.store,
        productId: url.pathname.split("/").at(-2),
        productName: names.product,
      }),
    });
  });
}
