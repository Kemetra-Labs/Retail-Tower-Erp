/** RTV-143 served rows with invented names. */
import type { NotSellingList, NotSellingRow } from "@/lib/not-selling-queries";

export const STORE_1 = "11111111-1111-4111-8111-111111111111";
export const STORE_2 = "22222222-2222-4222-8222-222222222222";
export const PRODUCT_1 = "33333333-3333-4333-8333-333333333333";
export const PRODUCT_2 = "44444444-4444-4444-8444-444444444444";

const WINDOW = { from: "2026-10-25", to: "2026-12-24" };

export function notSellingRow(patch: Partial<NotSellingRow> = {}): NotSellingRow {
  return {
    storeId: STORE_1,
    storeName: "Nile Corner",
    storeStatus: "active",
    productId: PRODUCT_1,
    productName: "Rose Water 250ml",
    catalogStatus: "active",
    trackingMode: "none",
    stockingUnit: "bottle",
    sellableOnHand: "18.0000",
    salesState: "no_sale",
    unitsSold: "0.0000",
    soldLines: 0,
    unitMismatchLines: 0,
    window: WINDOW,
    lastArrival: { at: "2026-09-01T10:00:00Z", source: "supplier" },
    askedButUnavailable: { events: 0, quantityRequested: 0 },
    trust: { state: "trusted", reason: null, salesLowerStock: true, lastCountedAt: null },
    ...patch,
  };
}

export function notSellingList(patch: Partial<NotSellingList> = {}): NotSellingList {
  return {
    rows: [notSellingRow()],
    nextCursor: null,
    asOf: "2026-12-24T09:00:00Z",
    windowDays: 60,
    window: WINDOW,
    completeness: "received_only",
    gaps: ["terminals_may_hold_unsent_sales"],
    salesLowerStock: true,
    storesNotEvaluated: [],
    ...patch,
  };
}
