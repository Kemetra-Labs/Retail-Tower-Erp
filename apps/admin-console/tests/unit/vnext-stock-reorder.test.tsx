import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import type { ReorderExplanation, ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import { whyPanel, whyTargetOf } from "@/lib/reorderExplanationLogic";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1841 Stock › Reorder in the browser tree, over the mocked wrapper: the role gate and tab,
 * the target selector in the URL and the query, the server's figures with nulls as Unknown (never
 * 0), the flags in words, paging, the error states, the links out and the Arabic copy.
 */
const STORE = "11111111-1111-4111-8111-111111111111";
let role = "owner";
let activeStore: { id: string; name: string } | null = null;

vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: activeStore,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const reorderRead = vi.fn();
const whyRead = vi.fn();
vi.mock("@/lib/reorder-suggestions-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/reorder-suggestions-queries")>()),
  consoleListReorderSuggestions: (...a: unknown[]) => reorderRead(...a),
  consoleGetReorderExplanation: (...a: unknown[]) => whyRead(...a),
}));

const tenant: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};

function adapter(allowed: readonly string[]): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: tenant,
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

function Where(): React.JSX.Element {
  const l = useLocation();
  return <output data-testid="where">{`${l.pathname}${l.search}`}</output>;
}

function mount(path = "/next/stock/reorder", allowed: readonly string[] = ["/inventory"]) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapter(allowed), workspaces: [], pickScope: async () => true }}
        >
          <OverlayRootProvider value={document.body}>
            <Routes>
              <Route path="/next/stock/:view?/:item?" element={<StockPage />} />
            </Routes>
            <Where />
          </OverlayRootProvider>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function row(over: Partial<ReorderSuggestion> = {}): ReorderSuggestion {
  return {
    storeId: STORE,
    storeName: "Nasr City",
    storeStatus: "active",
    productId: "22222222-2222-4222-8222-222222222222",
    productName: "Olive oil 1L",
    stockingUnit: "bottle",
    sellableOnHand: "10.0000",
    inboundInTransit: "4.0000",
    unitsSold: "56.0000",
    unitMismatchLines: 0,
    window: { from: "2026-11-17", to: "2026-12-14" },
    coveredDays: 28,
    shortHistory: false,
    velocityPerDay: "2.0000",
    coverState: "ok",
    daysOfCover: "5.0",
    askedButUnavailable: { events: 0, quantityRequested: 0 },
    velocityMayUnderstate: false,
    suggestedQuantity: "14.0000",
    ...over,
  };
}

const UNKNOWN_ROW = row({
  productId: "33333333-3333-4333-8333-333333333333",
  productName: "Rice 5kg",
  stockingUnit: null,
  sellableOnHand: null,
  inboundInTransit: "0.0000",
  unitsSold: "0.0000",
  velocityPerDay: "0.0000",
  coverState: "unknown",
  daysOfCover: null,
  suggestedQuantity: null,
  coveredDays: 9,
  shortHistory: true,
});

const FLAGGED_ROW = row({
  productId: "44444444-4444-4444-8444-444444444444",
  productName: "Tea 100 bags",
  sellableOnHand: "0.0000",
  inboundInTransit: "0.0000",
  daysOfCover: "0.0",
  velocityMayUnderstate: true,
  askedButUnavailable: { events: 3, quantityRequested: 7 },
  unitMismatchLines: 2,
  suggestedQuantity: "28.0000",
});

function page(rows: ReorderSuggestion[], nextCursor: string | null = null, target = 14) {
  return {
    status: 200,
    data: {
      rows,
      nextCursor,
      asOf: "2026-12-15T10:00:00Z",
      targetCoverDays: target,
      window: { from: "2026-11-17", to: "2026-12-14" },
      completeness: "received_only",
      gaps: ["terminals_may_hold_unsent_sales"],
    },
  };
}

const rowOf = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;

beforeEach(() => {
  role = "owner";
  activeStore = null;
  reorderRead.mockReset();
  whyRead.mockReset();
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("gate and tab", () => {
  test("the tab shows for the read roles and is hidden for a cashier", async () => {
    reorderRead.mockResolvedValue(page([]));
    mount("/next/stock/low");
    expect(screen.getByRole("link", { name: "Reorder" })).toBeTruthy();
    cleanup();
    role = "cashier";
    mount("/next/stock/reorder");
    expect(screen.queryByRole("link", { name: "Reorder" })).toBeNull();
    expect(reorderRead).not.toHaveBeenCalled();
  });
});

describe("figures", () => {
  test("served figures as given; nulls are Unknown, never 0", async () => {
    reorderRead.mockResolvedValue(page([row(), FLAGGED_ROW, UNKNOWN_ROW]));
    mount();
    await screen.findByText("Olive oil 1L");
    expect(reorderRead).toHaveBeenCalledWith({});

    const ok = within(rowOf("Olive oil 1L"));
    expect(ok.getByText("56")).toBeTruthy();
    expect(ok.getByText("5")).toBeTruthy();
    expect(ok.getByText("14")).toBeTruthy();
    expect(ok.getByText("On the way:", { exact: false }).textContent).toContain("4");

    const unknown = rowOf("Rice 5kg");
    const cells = unknown.querySelectorAll("td");
    // on hand, cover and suggestion: the server's null is a word, never a zero
    expect(cells[3]?.textContent).toBe("Unknown");
    expect(cells[4]?.textContent).toBe("Unknown: no stock record");
    expect(cells[5]?.textContent).toBe("Unknown");
    expect(cells[5]?.textContent).not.toContain("0");
    expect(within(unknown).getByText("Days of sales counted: 9 of 28")).toBeTruthy();

    // the received-only notice is always shown, and a proposal is never an order
    expect(screen.getByText("A proposal to review, not a purchase order")).toBeTruthy();
    expect(screen.getByText(/An offline till may still hold sales/)).toBeTruthy();
    expect(screen.getByText("Shown: 3")).toBeTruthy();
  });

  test("flags in plain words: may understate, empty shelf, turned away, other units", async () => {
    reorderRead.mockResolvedValue(page([FLAGGED_ROW]));
    mount();
    const r = within(
      await screen.findByText("Tea 100 bags").then((n) => n.closest("tr") as HTMLElement),
    );
    expect(r.getByText("Demand may be higher than sales")).toBeTruthy();
    expect(r.getByText("The shelf was empty")).toBeTruthy();
    expect(r.getByText("Customers turned away: 3, quantity asked: 7")).toBeTruthy();
    expect(r.getByText("Lines in another unit, not counted: 2")).toBeTruthy();
  });

  test("no recent sales says so, and the empty list says why", async () => {
    reorderRead.mockResolvedValueOnce(
      page([
        row({ coverState: "no_recent_sales", daysOfCover: null, suggestedQuantity: "0.0000" }),
      ]),
    );
    mount();
    expect(await screen.findByText("No recent sales")).toBeTruthy();
    cleanup();
    reorderRead.mockResolvedValueOnce(page([]));
    mount();
    expect(await screen.findByText("No suggestions")).toBeTruthy();
    expect(screen.getByText("Target: 14 days")).toBeTruthy();
  });

  test("no complete day of sales: pace, cover and suggestion are not shown as 0", async () => {
    reorderRead.mockResolvedValueOnce(
      page([
        row({
          coveredDays: 0,
          shortHistory: true,
          unitsSold: "0.0000",
          velocityPerDay: "0.0000",
          coverState: "no_recent_sales",
          daysOfCover: null,
          suggestedQuantity: "0.0000",
        }),
      ]),
    );
    mount();
    expect(await screen.findByText("Not known yet: no complete day of sales")).toBeTruthy();
    expect(screen.queryByText("No recent sales")).toBeNull();
    expect(screen.getAllByText("Unknown")).toHaveLength(2);
  });
});

describe("target and paging", () => {
  test("the target writes the URL and reads again with target_cover_days and the active store", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    reorderRead.mockResolvedValue(page([row()]));
    mount();
    await screen.findByText("Olive oil 1L");
    expect(reorderRead).toHaveBeenLastCalledWith({ store_id: STORE });
    fireEvent.change(screen.getByLabelText("Target cover"), { target: { value: "28" } });
    await waitFor(() =>
      expect(reorderRead).toHaveBeenLastCalledWith({ target_cover_days: 28, store_id: STORE }),
    );
    expect(screen.getByTestId("where").textContent).toBe("/next/stock/reorder?cover=28");
    expect(
      screen.getByLabelText("Target cover").closest("form")?.getAttribute("data-dirty-guard"),
    ).toBe("off");
  });

  test("a target from the URL is read and offered", async () => {
    reorderRead.mockResolvedValue(page([row()], null, 10));
    mount("/next/stock/reorder?cover=10");
    await screen.findByText("Olive oil 1L");
    expect(reorderRead).toHaveBeenCalledWith({ target_cover_days: 10 });
    expect((screen.getByLabelText("Target cover") as HTMLSelectElement).value).toBe("10");
  });

  test("Show more follows the cursor and keeps the rows", async () => {
    reorderRead
      .mockResolvedValueOnce(page([row()], "next1"))
      .mockResolvedValueOnce(page([UNKNOWN_ROW]));
    mount();
    await screen.findByText("Olive oil 1L");
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByText("Rice 5kg");
    expect(reorderRead).toHaveBeenLastCalledWith({ cursor: "next1" });
    expect(screen.getByText("Olive oil 1L")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });
});

describe("errors", () => {
  test("a 404 is the non-disclosing not-available line, with no retry", async () => {
    reorderRead.mockResolvedValue({
      status: 404,
      error: { error: { code: "not_found", message: "Not Found" } },
    });
    mount();
    expect(
      await screen.findByText("Reorder suggestions are not available for this scope."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  test("a 500 says so with the request id and a retry, never the server's message", async () => {
    reorderRead.mockResolvedValueOnce({
      status: 500,
      error: {
        error: {
          code: "system_failure",
          message: "internal boom",
          request_id: "9b2d5c1e-0000-4000-8000-000000000001",
        },
      },
    });
    mount();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load the reorder suggestions.");
    expect(alert.textContent).not.toContain("internal boom");
    expect(alert.textContent).not.toContain("system_failure");
    reorderRead.mockResolvedValueOnce(page([row()]));
    fireEvent.click(within(alert).getByRole("button"));
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
  });
});

describe("rate limit", () => {
  test("a 429 says how long to wait, with a retry and no server message", async () => {
    reorderRead.mockResolvedValue({
      status: 429,
      retryAfter: 12,
      error: { error: { code: "rate_limited", message: "slow down" } },
    });
    mount();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Retry in 12 seconds.");
    expect(alert.textContent).not.toContain("slow down");
    expect(within(alert).getByRole("button")).toBeTruthy();
  });
});

describe("links out", () => {
  test("Purchasing and Transfers only where the member may open them; no write control", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    mount("/next/stock/reorder", ["/inventory", "/purchasing"]);
    await screen.findByText("Olive oil 1L");
    const panel = screen.getByRole("region", { name: "Reorder suggestions" });
    expect(
      within(panel).getByRole("link", { name: "Purchasing (goods receipts)" }).getAttribute("href"),
    ).toBe("/next/stock/purchasing/receipts");
    expect(
      within(panel).getByRole("link", { name: "Transfers between stores" }).getAttribute("href"),
    ).toBe("/next/stock/transfers");
    cleanup();
    mount("/next/stock/reorder", []);
    await screen.findByText("Olive oil 1L");
    expect(screen.queryByText("This page creates no order. To act, open:")).toBeNull();
  });
});

describe("Arabic", () => {
  test("renders in Arabic with Unknown in words and figures isolated LTR", async () => {
    setLocale("ar");
    reorderRead.mockResolvedValue(page([row(), UNKNOWN_ROW]));
    mount();
    await screen.findByText("Olive oil 1L");
    expect(screen.getByRole("link", { name: "إعادة الطلب" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "اقتراحات إعادة الطلب" })).toBeTruthy();
    expect(screen.getByText("اقتراح للمراجعة، وليس طلب شراء")).toBeTruthy();
    const unknown = rowOf("Rice 5kg");
    expect(unknown.querySelectorAll("td")[5]?.textContent).toBe("غير معروف");
    expect(within(unknown).getByText("غير معروف: لا يوجد سجل مخزون")).toBeTruthy();
    const figure = within(rowOf("Olive oil 1L")).getByText("56");
    expect(figure.getAttribute("dir")).toBe("ltr");
    expect(document.body.textContent).not.toMatch(/reorder\.[a-z]+/);
  });
});

describe("Why is it running out? (RTV-54)", () => {
  const PRODUCT = "22222222-2222-4222-8222-222222222222";
  const PANEL = `why.${STORE}.${PRODUCT}`;

  function why(over: Partial<ReorderExplanation> = {}): ReorderExplanation {
    return {
      storeId: STORE,
      storeName: "Nasr City",
      productId: PRODUCT,
      productName: "Olive oil 1L",
      stockingUnit: "bottle",
      stock: {
        sellableOnHand: "10.0000",
        inboundInTransit: "4.0000",
        trust: "trusted",
        reason: null,
        lastCountedAt: "2026-12-10T10:00:00Z",
        salesLowerStock: true,
      },
      cover: { state: "ok", daysOfCover: "5.0" },
      pace: {
        window: { from: "2026-11-17", to: "2026-12-14" },
        coveredDays: 28,
        unitsSold: "56.0000",
        velocityPerDay: "2.0000",
        unitMismatchLines: 0,
        recent: {
          from: "2026-12-08",
          to: "2026-12-14",
          days: 7,
          unitsSold: "28.0000",
          perDay: "4.0000",
        },
        earlier: {
          from: "2026-11-17",
          to: "2026-12-07",
          days: 21,
          unitsSold: "28.0000",
          perDay: "1.3333",
        },
      },
      movements: {
        since: "2026-11-17",
        kinds: [{ kind: "transfer_out", quantity: "-6.0000", count: 2 }],
        lastReceived: {
          at: "2026-11-01T10:00:00Z",
          kind: "supplier_receipt",
          quantity: "60.0000",
        },
      },
      askedButUnavailable: { events: 0, quantityRequested: 0 },
      causes: ["selling_faster", "no_recent_delivery"],
      asOf: "2026-12-15T10:00:00Z",
      completeness: "received_only",
      gaps: ["terminals_may_hold_unsent_sales"],
      ...over,
    };
  }
  const notTrusted = (reason: ReorderExplanation["stock"]["reason"], salesLowerStock = true) =>
    why({
      stock: { ...why().stock, trust: "not_trusted", reason, salesLowerStock },
      cover: { state: "not_judged", daysOfCover: null },
    });

  test("the panel address names one store and one product, and nothing else", () => {
    expect(whyPanel({ storeId: STORE, productId: PRODUCT })).toBe(PANEL);
    expect(whyTargetOf(PANEL)).toEqual({ storeId: STORE, productId: PRODUCT });
    for (const bad of [null, "", "edit", "why", `why.${STORE}`, `${PANEL}.x`, "why.a.b"]) {
      expect(whyTargetOf(bad)).toBeNull();
    }
  });

  test("a row's button opens it with the trusted figures and causes; closing returns to the button", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    whyRead.mockResolvedValue({ status: 200, data: why() });
    mount();
    const open = await screen.findByRole("button", { name: /Olive oil 1L, Nasr City/ });
    fireEvent.click(open);
    const panel = within(await screen.findByRole("dialog", { name: /Why is it running out/ }));
    expect(await panel.findByText("The recorded stock can be trusted")).toBeTruthy();
    expect(whyRead).toHaveBeenCalledWith({ storeId: STORE, productId: PRODUCT });
    expect(screen.getByTestId("where").textContent).toBe(`/next/stock/reorder?panel=${PANEL}`);
    expect(panel.getByText("Days of cover").nextElementSibling?.textContent).toContain("5");
    expect(panel.getByText(/selling faster in the last 7 days/)).toBeTruthy();
    expect(panel.getByText(/no receipt is recorded in the last 28 days/)).toBeTruthy();
    expect(panel.getByText("Sent to another store").closest("li")?.textContent).toContain("-6");
    expect(panel.getByText(/Last received/).textContent).toContain("60");
    fireEvent.click(panel.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(open));
  });

  test("sales that don't lower stock: said plainly, no days of cover, and the list is not to be relied on", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    whyRead.mockResolvedValue({ status: 200, data: notTrusted("sales_not_lowering_stock", false) });
    mount(`/next/stock/reorder?panel=${PANEL}`);
    const alert = await screen.findByText("The recorded stock can't be trusted yet");
    const note = alert.closest('[role="alert"]') as HTMLElement;
    expect(note.textContent).toContain("sales don't lower the recorded stock");
    expect(note.textContent).toContain("Don't rely on them for this product");
    const panel = within(screen.getByRole("dialog"));
    expect(panel.getByText("Not given: the stock can't be trusted")).toBeTruthy();
    expect(
      panel.getByText("Sales lower the recorded stock").nextElementSibling?.textContent,
    ).toContain("No");
  });

  test("every reason has its own words; one this Console does not know is still not trusted", async () => {
    const reasons = [
      "no_stock_record",
      "negative_stock",
      "cannot_be_counted_yet",
      "never_counted",
      "refused_sale_waiting",
      "refused_sale_written_off",
      "moved_while_counting",
      "counted_with_stock_not_for_sale",
      "sales_not_lowering_stock",
      "sold_before_sales_lowered_stock",
      "recorded_after_the_count",
      "erpnext_change_not_imported",
      "sales_missing_from_stock",
      "a_new_reason",
    ] as const;
    const seen = new Set<string>();
    for (const reason of reasons) {
      reorderRead.mockResolvedValue(page([row()]));
      whyRead.mockResolvedValue({
        status: 200,
        data: notTrusted(reason as ReorderExplanation["stock"]["reason"]),
      });
      mount(`/next/stock/reorder?panel=${PANEL}`);
      await screen.findByText("The recorded stock can't be trusted yet");
      seen.add(screen.getByTestId("why-trust").textContent ?? "");
      cleanup();
    }
    expect(seen.size).toBe(reasons.length);
  });

  test("sales in another unit: said beside the pace, and the missing cover is not blamed on the stock", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    whyRead.mockResolvedValue({
      status: 200,
      data: why({
        cover: { state: "not_judged", daysOfCover: null },
        pace: { ...why().pace, unitMismatchLines: 4 },
      }),
    });
    mount(`/next/stock/reorder?panel=${PANEL}`);
    expect(await screen.findByText("Not given: some sales are in another unit")).toBeTruthy();
    const panel = within(await screen.findByRole("dialog"));
    expect(panel.getByText("Lines in another unit, not counted: 4")).toBeTruthy();
  });

  test("missing figures are words, never a zero; no cause says so", async () => {
    reorderRead.mockResolvedValue(page([]));
    const base = notTrusted("no_stock_record");
    whyRead.mockResolvedValue({
      status: 200,
      data: {
        ...base,
        stock: { ...base.stock, sellableOnHand: null, lastCountedAt: null },
        pace: { ...base.pace, coveredDays: 0, recent: null, earlier: null },
        movements: { ...base.movements, kinds: [], lastReceived: null },
        askedButUnavailable: { events: 2, quantityRequested: 3 },
        causes: [],
      },
    });
    mount(`/next/stock/reorder?panel=${PANEL}`);
    expect(await screen.findAllByText("Unknown")).toHaveLength(2);
    const panel = within(await screen.findByRole("dialog"));
    // The list gives no cover either, so it is not warned about.
    expect(panel.queryByText(/Don't rely on them for this product/)).toBeNull();
    expect(panel.getByText("Never counted")).toBeTruthy();
    expect(panel.getByText("The records show no clear reason.")).toBeTruthy();
    expect(panel.getByText("Nothing except sales, returns and voids.")).toBeTruthy();
    expect(panel.getByText("No receipt is recorded.")).toBeTruthy();
    expect(panel.getByText("Customers turned away: 2, quantity asked: 3")).toBeTruthy();
    expect(panel.queryByText(/Sold per day:/)).toBeNull();
  });

  test("a refused product says it is not available; a failure can be retried", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    whyRead.mockResolvedValue({ status: 404, error: { error: { code: "not_found" } } });
    mount(`/next/stock/reorder?panel=${PANEL}`);
    expect(await screen.findByText(/No explanation is available for this product/)).toBeTruthy();
    cleanup();
    whyRead.mockResolvedValue({ status: 500, error: { error: { code: "system_failure" } } });
    mount(`/next/stock/reorder?panel=${PANEL}`);
    const failed = await screen.findByText("Could not load the explanation.");
    whyRead.mockResolvedValue({ status: 200, data: why() });
    fireEvent.click(within(failed.closest('[role="alert"]') as HTMLElement).getByRole("button"));
    expect(await screen.findByText("The recorded stock can be trusted")).toBeTruthy();
  });

  test("Arabic", async () => {
    setLocale("ar");
    reorderRead.mockResolvedValue(page([row()]));
    whyRead.mockResolvedValue({ status: 200, data: notTrusted("never_counted") });
    mount(`/next/stock/reorder?panel=${PANEL}`);
    expect(await screen.findByText("لا يمكن الوثوق بالمخزون المسجّل بعد")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/reorder\.[a-z]+/);
  });
});
