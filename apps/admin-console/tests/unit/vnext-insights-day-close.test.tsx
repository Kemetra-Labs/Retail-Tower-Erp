import { tFor } from "@/i18n";
import { setLocale } from "@/i18n/locale";
import { cardsFor } from "@/next/insights/catalog";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CAIRO_SCOPE, TENANT, mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RTV-156 Insights › Day close in the page: a store is needed; by default yesterday in the store's
 * zone; the five reads for that one day; clean only when all are done; a store manager never
 * reads posting or quarantine and is never told the day is clean; a failed read is not known.
 */
const S1 = "0195a3c4-0000-7000-8000-0000000c5001";
const reads = {
  summary: vi.fn(),
  cash: vi.fn(),
  tills: vi.fn(),
  quarantine: vi.fn(),
  closes: vi.fn(),
};
vi.mock("@/lib/shift-close-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/shift-close-queries")>()),
  consoleListShiftCloses: (...a: unknown[]) => reads.closes(...a),
}));
vi.mock("@/lib/sales-summary-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-summary-queries")>()),
  consoleGetSalesSummary: (...a: unknown[]) => reads.summary(...a),
}));
vi.mock("@/lib/cash-differences-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cash-differences-queries")>()),
  consoleGetCashDifferences: (...a: unknown[]) => reads.cash(...a),
}));
vi.mock("@/lib/device-health-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/device-health-queries")>()),
  consoleListDeviceHealth: (...a: unknown[]) => reads.tills(...a),
}));
vi.mock("@/lib/sale-quarantine-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sale-quarantine-queries")>()),
  consoleListQuarantinedSales: (...a: unknown[]) => reads.quarantine(...a),
}));
let role = "owner";
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: store, role }),
}));
vi.mock("@/attention/useOverviewPanels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/attention/useOverviewPanels")>()),
  useActiveStoreZone: () => ({ timeZone: "Africa/Cairo", ready: true }),
}));
vi.mock("@/context/useStoreAccess", () => ({ useStoreAccess: () => "all" }));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

let store: string | null = S1;
const en = tFor("en");
const PATH = "/next/insights/day-close";
const ok = (data: unknown) => ({ status: 200, data });

const summary = () =>
  ok({
    asOf: "2026-10-23T08:30:00Z",
    stores: [
      {
        storeRef: S1,
        storeTimezone: "Africa/Cairo",
        currentBusinessDate: "2026-10-23",
        days: [
          {
            businessDate: "2026-10-22",
            kpis: {
              erpPosting: {
                posted: 3,
                pending: 0,
                failed: 0,
                unknown: 0,
                beforeBooksStart: 0,
              },
              syncStatus: { captured: 0, synced: 3, failedRetryable: 0, failedNeedsRepair: 0 },
            },
          },
        ],
      },
    ],
  });
const cash = () =>
  ok({
    limits: { currencyCode: "EGP", perShift: "50.0000" },
    stores: [
      {
        storeRef: S1,
        currencies: [
          {
            currencyCode: "EGP",
            countedCloses: 2,
            closesWithDifference: 0,
            closesAtOrOverLimit: 0,
          },
        ],
        uncountedForcedCloses: 0,
        openShifts: 0,
        silentTills: 0,
      },
    ],
  });
const tills = () =>
  ok({
    items: [
      {
        deviceId: "d1",
        label: "Till 1",
        trustState: "active",
        heartbeatAt: "2026-10-23T08:00:00Z",
        saleQueue: { pending: 0, deadLetter: 0, heldPreviousPairing: 0, oldestPendingAt: null },
      },
    ],
    nextCursor: null,
  });

const mount = (path = PATH, scope = CAIRO_SCOPE(S1)) => mountInsights(path, pathsFor(role), scope);
const text = () => document.body.textContent ?? "";
const shows = (key: Parameters<typeof en>[0]) => waitFor(() => expect(text()).toContain(en(key)));

beforeEach(() => {
  role = "owner";
  store = S1;
  for (const read of Object.values(reads)) read.mockReset();
  reads.summary.mockResolvedValue(summary());
  reads.cash.mockResolvedValue(cash());
  reads.tills.mockResolvedValue(tills());
  reads.quarantine.mockResolvedValue(ok({ items: [], nextCursor: null }));
  reads.closes.mockResolvedValue(
    ok({
      items: [{ deviceId: "d1", voidCashReported: true, voidCashToCheck: false }],
      nextCursor: null,
    }),
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocale("en");
});

describe("Insights › Day close", () => {
  test("yesterday, the tills first, then that day and store, clean, and no link on a done line", async () => {
    mount();
    await shows("dayClose.verdict.clean");
    expect(screen.getAllByText(en("dayClose.status.done"))).toHaveLength(5);
    expect(reads.summary).toHaveBeenCalledWith({
      from: "2026-10-22",
      to: "2026-10-22",
      store_id: S1,
    });
    expect(reads.cash).toHaveBeenCalledWith({
      from: "2026-10-22",
      to: "2026-10-22",
      store_id: S1,
    });
    expect(screen.queryByRole("link", { name: en("dayClose.link.devices") })).toBeNull();
    expect(reads.closes).toHaveBeenCalledWith({
      store_id: S1,
      closed_from: "2026-10-21T21:00:00.000Z",
      closed_to: "2026-10-22T21:00:00.000Z",
      page_size: 200,
    });
    // A sale a till reports as sent must already be with the server when the sales are read.
    expect(reads.tills.mock.invocationCallOrder[0]).toBeLessThan(
      reads.summary.mock.invocationCallOrder[0],
    );
  });

  test("a failed sales read says the day could not load", async () => {
    reads.summary.mockRejectedValue(new Error("offline"));
    mount();
    await shows("dayClose.failed");
    expect(text()).not.toContain(en("dayClose.verdict.clean"));
  });

  test("today is never clean", async () => {
    mount(`${PATH}?date=2026-10-23`);
    await shows("dayClose.verdict.unknown");
    expect(text()).toContain(en("dayClose.reason.dayRunning"));
    expect(text()).not.toContain(en("dayClose.verdict.clean"));
  });

  test("a failed read is not known, offers a retry and is never clean", async () => {
    reads.tills.mockResolvedValue({ status: 500 });
    mount();
    await shows("dayClose.verdict.unknown");
    expect(text()).toContain(en("dayClose.reason.noRead"));
    expect(screen.getByRole("link", { name: en("dayClose.link.devices") })).toBeTruthy();
  });

  test("a store manager reads no system facts and gets no clean result", async () => {
    role = "store_manager";
    mount();
    await shows("dayClose.verdict.unknown");
    expect(screen.getAllByText(en("dayClose.reason.noRole"))).toHaveLength(2);
    expect(reads.quarantine).not.toHaveBeenCalled();
  });

  test("without a store nothing is read", async () => {
    store = null;
    mount(PATH, TENANT);
    await shows("dayClose.chooseStore");
    for (const read of Object.values(reads)) expect(read).not.toHaveBeenCalled();
  });

  test("the card is offered to the roles that may read it", () => {
    for (const r of ["owner", "tenant_admin", "store_manager"]) {
      expect(cardsFor(pathsFor(r)).map((card) => card.id)).toContain("day-close");
    }
    expect(cardsFor(pathsFor("store_staff")).map((card) => card.id)).not.toContain("day-close");
  });
});
