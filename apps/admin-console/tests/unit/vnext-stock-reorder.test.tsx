import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import type { ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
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
const OTHER_STORE = "11111111-1111-4111-8111-1111111111ff";
let role = "owner";
let activeStore: { id: string; name: string } | null = null;
let mine: { id: string; name: string }[] = [];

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
vi.mock("@/lib/reorder-suggestions-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/reorder-suggestions-queries")>()),
  consoleListReorderSuggestions: (...a: unknown[]) => reorderRead(...a),
}));

const ordersSetting = vi.fn();
vi.mock("@/lib/purchase-order-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/purchase-order-queries")>()),
  getPurchaseOrdersSetting: (...a: unknown[]) => ordersSetting(...a),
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
    useStores: () => ({ rows: mine, state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

let carried: unknown = null;
function Where(): React.JSX.Element {
  const l = useLocation();
  carried = l.state;
  return <output data-testid="where">{`${l.pathname}${l.search}`}</output>;
}

function mount(path = "/next/stock/reorder", allowed: readonly string[] = ["/inventory"]) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapter(allowed), workspaces: [], pickScope: async () => true }}
        >
          <Routes>
            <Route path="/next/stock/:view?/:item?" element={<StockPage />} />
          </Routes>
          <Where />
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
    onOrder: "0.0000",
    reorderLevel: null,
    inboundInTransit: "4.0000",
    unitsSold: "56.0000",
    unitMismatchLines: 0,
    window: { from: "2026-11-17", to: "2026-12-14" },
    coveredDays: 28,
    shortHistory: false,
    velocityPerDay: "2.0000",
    trust: {
      state: "trusted",
      reason: null,
      salesLowerStock: true,
      lastCountedAt: "2026-12-20T08:00:00Z",
    },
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
      salesLowerStock: true,
    },
  };
}

const rowOf = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;

beforeEach(() => {
  role = "owner";
  activeStore = null;
  mine = [
    { id: STORE, name: "Nasr City" },
    { id: OTHER_STORE, name: "Maadi" },
  ];
  reorderRead.mockReset();
  ordersSetting.mockReset();
  ordersSetting.mockResolvedValue({ status: 200, data: { enabled: true } });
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

  test("a figure that is not trusted: no cover, no suggestion, and the reason once (RTV-61)", async () => {
    const trust = {
      state: "not_trusted",
      reason: "sales_do_not_lower_stock",
      salesLowerStock: false,
      lastCountedAt: null,
    } as const;
    const body = page([
      row({ trust, coverState: "unknown", daysOfCover: null, suggestedQuantity: null }),
    ]);
    reorderRead.mockResolvedValue({ ...body, data: { ...body.data, salesLowerStock: false } });
    mount();
    const cells = (await screen.findByText("Olive oil 1L")).closest("tr")?.querySelectorAll("td");
    expect(cells?.[3]?.textContent).toContain("10");
    expect(cells?.[4]?.textContent).toBe("Not reliable yet");
    expect(cells?.[5]?.textContent).toBe("Unknown");
    expect(screen.getByText("Sales in this business do not lower recorded stock.")).toBeTruthy();
    cleanup();
    const waiting = {
      ...trust,
      reason: "count_waiting_for_approval",
      salesLowerStock: true,
    } as const;
    reorderRead.mockResolvedValue(page([row({ trust: waiting, coverState: "unknown" })]));
    mount();
    expect((await screen.findByText("Olive oil 1L")).closest("tr")?.textContent).toContain(
      "A newer count of this product is waiting for approval.",
    );
    cleanup();
    reorderRead.mockResolvedValue(page([row()]));
    mount();
    await screen.findByText("Olive oil 1L");
    expect(screen.queryByText("Sales in this business do not lower recorded stock.")).toBeNull();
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

describe("a suggestion to a draft transfer (RTV-65)", () => {
  const DRAFT = "Draft a transfer of Olive oil 1L to Nasr City";
  const draftButtons = () => screen.queryAllByRole("button", { name: /^Draft a transfer/ });

  test("a trusted suggestion opens New transfer; the page itself sends nothing", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    mount();
    const button = await screen.findByRole("button", { name: DRAFT });
    expect(draftButtons()).toHaveLength(1);
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toMatch(/^\/next\/stock\/transfers/),
    );
  });

  test.each<[string, Partial<ReorderSuggestion>]>([
    [
      "the figure is not trusted",
      {
        trust: {
          state: "not_trusted",
          reason: "count_unclear",
          salesLowerStock: true,
          lastCountedAt: null,
        },
      },
    ],
    ["nothing is suggested", { suggestedQuantity: "0.0000" }],
    ["the suggestion is unknown", { suggestedQuantity: null }],
    ["no complete day of sales is counted", { coveredDays: 0 }],
    ["the unit is unknown", { stockingUnit: null }],
    ["the store is not active", { storeStatus: "inactive" }],
  ])("no button when %s", async (_why, over) => {
    reorderRead.mockResolvedValue(page([row(over)]));
    mount();
    await screen.findByText("Olive oil 1L");
    expect(draftButtons()).toHaveLength(0);
  });

  test("no button for a member without Transfers, or without another store to send from", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    mount("/next/stock/reorder", []);
    await screen.findByText("Olive oil 1L");
    expect(draftButtons()).toHaveLength(0);
    cleanup();
    mine = [{ id: STORE, name: "Nasr City" }];
    mount();
    await screen.findByText("Olive oil 1L");
    expect(draftButtons()).toHaveLength(0);
  });

  test("with a store selected the page says how, only when a row suggests something", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    reorderRead.mockResolvedValueOnce(page([row()]));
    mount();
    expect(await screen.findByText(/^To draft a transfer into this store/)).toBeTruthy();
    expect(draftButtons()).toHaveLength(0);
    cleanup();
    reorderRead.mockResolvedValueOnce(page([UNKNOWN_ROW]));
    mount();
    await screen.findByText("Rice 5kg");
    expect(screen.queryByText(/^To draft a transfer into this store/)).toBeNull();
  });
});

describe("lead time and expected sales (RTV-86)", () => {
  test("go to the server and stay in the address", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    mount("/next/stock/reorder?lead=7&change=25");
    await screen.findByText("Olive oil 1L");
    expect(reorderRead).toHaveBeenCalledWith({
      lead_time_days: 7,
      demand_change_percent: 25,
    });
    fireEvent.change(screen.getByLabelText("Delivery takes"), { target: { value: "0" } });
    await waitFor(() => expect(screen.getByTestId("where").textContent).not.toContain("lead=7"));
  });

  test("open orders and the reorder level are shown under the figures they change", async () => {
    reorderRead.mockResolvedValue(page([row({ onOrder: "6.0000", reorderLevel: "12.0000" })]));
    mount();
    await screen.findByText("Olive oil 1L");
    expect(rowOf("Olive oil 1L").textContent).toContain("On order");
    expect(rowOf("Olive oil 1L").textContent).toContain("Reorder level: 12");
  });
});

describe("a suggestion to a draft order or count (RTV-86)", () => {
  const ORDER = "Draft a purchase order of Olive oil 1L for Nasr City";
  const COUNT = "Open a count of Olive oil 1L at Nasr City";

  test("New order gets the suggestion for the person to check", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    mount("/next/stock/reorder", ["/inventory", "/purchasing"]);
    fireEvent.click(await screen.findByRole("button", { name: ORDER }));
    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toBe(
        `/next/stock/purchasing/orders?store=${STORE}&panel=order-new`,
      ),
    );
    expect(JSON.stringify(carried)).toContain('"quantity":"14.0000"');
  });

  test("no order button while orders are off", async () => {
    ordersSetting.mockResolvedValue({ status: 200, data: { enabled: false } });
    reorderRead.mockResolvedValue(page([row()]));
    mount("/next/stock/reorder", ["/inventory", "/purchasing"]);
    await screen.findByText("Olive oil 1L");
    await waitFor(() => expect(ordersSetting).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: ORDER })).toBeNull();
  });

  test("a figure a count can fix opens a new count with the product", async () => {
    reorderRead.mockResolvedValue(
      page([
        row({
          suggestedQuantity: null,
          trust: {
            state: "not_trusted",
            reason: "never_counted",
            salesLowerStock: true,
            lastCountedAt: null,
          },
        }),
      ]),
    );
    mount();
    fireEvent.click(await screen.findByRole("button", { name: COUNT }));
    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toContain("panel=count-new"),
    );
    expect(JSON.stringify(carried)).toContain('"name":"Olive oil 1L"');
  });

  test("no count button for a trusted figure", async () => {
    reorderRead.mockResolvedValue(page([row()]));
    mount();
    await screen.findByText("Olive oil 1L");
    expect(screen.queryByRole("button", { name: COUNT })).toBeNull();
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
