import { receiptsOpenable } from "@/next/sales/ByStore";
import { shownStore } from "@/next/sales/Receipts";
import { RecordPanel } from "@/next/sales/RecordPanel";
import { salesCopyFor } from "@/next/sales/copy";
import { lastGoodRead } from "@/next/sales/freshness";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1729 correctness round (owner review): receipt repair state is per record, the store the view
 * reads is always a store of the scope, and "Updated" does not move on a failed read.
 */
const STORE_A = "0190f000-0000-7000-8000-0000000005a1";
const STORE_B = "0190f000-0000-7000-8000-0000000005a2";
const SALE = "0190f000-0000-7000-8000-0000000007a1";

let detailStore = STORE_A;
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleDetail: () => ({
    isLoading: false,
    retry: () => {},
    detail: {
      summary: {
        saleRef: SALE,
        storeRef: detailStore,
        saleNumber: "R-1",
        businessDate: "2026-12-06",
        occurredAt: "2026-12-06T10:00:00Z",
        device: { label: "Till 1" },
        operator: { displayName: "Mona" },
        currencyCode: "EGP",
        posTotal: "30.0000",
        erpPostingState: "posted",
      },
      storeTimezone: "Africa/Cairo",
      erpPosting: { sale: "posted", return: "none" },
      tenderState: "recorded",
      tenders: [],
      lines: [],
      changeGiven: null,
    },
  }),
}));
vi.mock("@/sales-core/useVatPerProduct", () => ({
  useVatPerProduct: () => ({ state: "off", retry: () => {} }),
}));
vi.mock("@/sales-core/usePostingRepair", () => ({
  usePostingRepair: () => ({
    outcome: undefined,
    pending: undefined,
    canRetry: false,
    confirm: async () => {},
    retry: async () => {},
    reset: () => {},
  }),
}));

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const scope = { tenantId: "t1", tenantName: "T", activeStoreId: null, role: "owner" };
const panel = (storeId: string) => (
  <MemoryRouter>
    <RecordPanel
      c={salesCopyFor("en")}
      scope={scope}
      sys
      saleRef={SALE}
      storeId={storeId}
      allowed={new Set()}
      onClose={() => {}}
    />
  </MemoryRouter>
);

describe("store-scope consistency", () => {
  const stores = [{ id: STORE_A }, { id: STORE_B }];
  test("the active store always wins; a URL store is used only once verified in the directory", () => {
    expect(shownStore(STORE_A, STORE_B, stores)).toBe(STORE_A);
    expect(shownStore(null, STORE_B, stores)).toBe(STORE_B);
    expect(shownStore(null, STORE_B.toUpperCase(), stores)).toBe(STORE_B.toUpperCase());
    expect(shownStore(null, "0190f000-0000-7000-8000-0000000009ff", stores)).toBe("");
    // Directory not loaded yet (or failed): nothing is verified, so nothing is read.
    expect(shownStore(null, STORE_B, [])).toBe("");
    expect(shownStore(null, null, stores)).toBe("");
  });

  test("a record of another store than the list is shown as not found, never as a receipt", () => {
    detailStore = STORE_B;
    render(panel(STORE_A));
    // Nothing of the receipt: not the figures, not the receipt number in the header.
    expect(screen.queryByText("Till 1")).toBeNull();
    expect(screen.queryByText("R-1", { exact: false })).toBeNull();
    expect(document.querySelector("#d-sales-panel-h")?.textContent ?? "").not.toMatch(/R-1/);
    detailStore = STORE_A;
    cleanup();
    render(panel(STORE_A));
    expect(screen.getByText("Till 1")).toBeTruthy();
  });

  test("a store id differing only in case is the same store", () => {
    detailStore = STORE_A.toUpperCase();
    render(panel(STORE_A));
    expect(screen.getByText("Till 1")).toBeTruthy();
    detailStore = STORE_A;
  });
});

describe("By store destinations", () => {
  test("with an active store only that store's row opens receipts; with none, every row does", () => {
    expect(receiptsOpenable(null, STORE_B)).toBe(true);
    expect(receiptsOpenable(STORE_A, STORE_A)).toBe(true);
    expect(receiptsOpenable(STORE_A.toUpperCase(), STORE_A)).toBe(true);
    expect(receiptsOpenable(STORE_A, STORE_B)).toBe(false);
  });
});

describe("freshness after failed reads", () => {
  test("only reads on screen with data count, and the page is as fresh as its oldest figures", () => {
    expect(lastGoodRead([])).toBeNull();
    expect(lastGoodRead([{ observers: 1, dataUpdatedAt: 0 }])).toBeNull();
    expect(lastGoodRead([{ observers: 0, dataUpdatedAt: 9 }])).toBeNull();
    expect(
      lastGoodRead([
        { observers: 1, dataUpdatedAt: 100 },
        { observers: 2, dataUpdatedAt: 50 },
        { observers: 1, dataUpdatedAt: 0 },
      ]),
    ).toBe(50);
  });

  test("a failed refetch leaves dataUpdatedAt, so Updated does not advance", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let fail = false;
    const observer = new QueryObserver(qc, {
      queryKey: ["sales-summary", "x"],
      queryFn: async () => {
        if (fail) throw new Error("down");
        return { ok: true };
      },
    });
    const off = observer.subscribe(() => {});
    await observer.refetch();
    const state = () => {
      const q = qc.getQueryCache().find({ queryKey: ["sales-summary", "x"] });
      if (!q) throw new Error("no query");
      return { observers: q.getObserversCount(), dataUpdatedAt: q.state.dataUpdatedAt };
    };
    const first = lastGoodRead([state()]);
    expect(first).not.toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    fail = true;
    await observer.refetch();
    expect(qc.getQueryCache().find({ queryKey: ["sales-summary", "x"] })?.state.status).toBe(
      "error",
    );
    expect(lastGoodRead([state()])).toBe(first);
    off();
  });
});
