import { setLocale } from "@/i18n";
import type { ItemSetup, ItemSetupProduct } from "@/lib/item-setup-queries";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  consoleGetItemSetup: vi.fn(),
  consoleSetItemSetupMode: vi.fn(),
  consoleListItemSetupProducts: vi.fn(),
  consoleAskItemSetupAgain: vi.fn(),
  consoleChooseItemSetupUnit: vi.fn(),
  platformApproveItemCreation: vi.fn(),
}));
vi.mock("@/lib/item-setup-queries", () =>
  Object.fromEntries(
    Object.keys(api).map((n) => [n, (...a: unknown[]) => api[n as keyof typeof api](...a)]),
  ),
);
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: null, role: "owner" }),
}));
const me = vi.hoisted(() => ({ platformAdmin: false }));
vi.mock("@/context/ActiveContextProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/context/ActiveContextProvider")>()),
  useActiveContextValue: () => ({ context: { user: { is_platform_admin: me.platformAdmin } } }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

import { createQueryClient } from "@/lib/query";
import { setupCopyFor } from "@/next/books/setupCopy";
import { ShellProvider } from "@/next/frame/context";
import BooksPage from "@/next/pages/BooksPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";

/**
 * RTV-147 the Item setup view, API mocked: each change of the setting asks first; only a platform
 * admin is offered the approval, and only after ERPNext has answered; both actions act on the
 * selected products, never on one that has a link; a refusal keeps the selection, and an answer
 * that may have applied is never re-sent; a member limited to some stores is not offered the view.
 */
const s = setupCopyFor("en");
const ok = <T,>(data: T) => ({ status: 200, data });
const refused = (status: number) => ({
  status,
  error: { error: { code: "x", request_id: `req-${status}` } },
});
const id = (n: number) => `0190f000-0000-7000-8000-0000000000${String(n).padStart(2, "0")}`;

const setup = (over: Partial<ItemSetup> = {}): ItemSetup => ({
  mode: "check",
  creationApprovedAt: null,
  lastReport: { at: "2026-12-20T09:00:00Z", outcome: "completed", failureCode: null },
  counts: { waiting: 0, ready: 1, suggested: 1, linked: 7, needsDecision: 2 },
  reasons: [
    { reason: "unit_unknown", count: 1 },
    { reason: "several_matches", count: 1 },
  ],
  ...over,
});
const product = (n: number, over: Partial<ItemSetupProduct> = {}): ItemSetupProduct => ({
  productId: id(n),
  name: `Product ${n}`,
  status: "ready",
  reason: null,
  itemCode: null,
  units: ["Piece"],
  chosenUnit: null,
  foundItems: [],
  checkedAt: "2026-12-20T09:00:00Z",
  ...over,
});
const NO_UNIT = product(1, { status: "needs_decision", reason: "unit_unknown", units: [] });
const SEVERAL = product(2, {
  status: "needs_decision",
  reason: "several_matches",
  foundItems: [
    { itemCode: "COLA-A", itemName: "Cola A", matchedBy: ["barcode", "sku"] },
    { itemCode: "COLA-B", itemName: "Cola B", matchedBy: ["barcode"] },
  ],
});
const FOUND = product(3, { status: "suggested", itemCode: "TEA-1", units: [] });

const adapter = (limited: boolean): VNextAdapter => ({
  userId: "u1",
  userName: "Salma",
  userInitial: "S",
  roleLabel: "",
  tenantName: "Delta",
  scope: { storeId: null, storeName: null, kind: "tenant", limited, accessCount: null },
  allowedPaths: new Set(),
  destinations: [],
  useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
  changeScope: async () => true,
  signOut: async () => {},
  supportBar: null,
  banners: null,
  renderSurface: (x) => x,
  salesAsk: null,
});

let search = "";
function Where() {
  search = useLocation().search;
  return null;
}

function mount(path = "/next/books/setup", limited = false) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapter(limited), workspaces: [], pickScope: async () => true }}
        >
          <OverlayRootProvider value={document.body}>
            <Routes>
              <Route
                path="/next/books/:view?/:item?"
                element={
                  <>
                    <BooksPage />
                    <Where />
                  </>
                }
              />
            </Routes>
          </OverlayRootProvider>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const row = (n: number) => screen.getByRole("row", { name: new RegExp(`Product ${n}`) });
const pick = (n: number) => fireEvent.click(screen.getByLabelText(s.selectRow(`Product ${n}`)));
const lastQuery = () => api.consoleListItemSetupProducts.mock.lastCall?.[1];

beforeAll(() => setLocale("en"));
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
  for (const f of Object.values(api)) f.mockReset();
  me.platformAdmin = false;
  api.consoleGetItemSetup.mockResolvedValue(ok(setup()));
  api.consoleListItemSetupProducts.mockResolvedValue(
    ok({ items: [NO_UNIT, SEVERAL, FOUND], nextCursor: null }),
  );
});
afterEach(cleanup);

describe("the setting", () => {
  test("off offers only to start checking, asks first and sends it once", async () => {
    api.consoleGetItemSetup.mockResolvedValue(ok(setup({ mode: "off", lastReport: null })));
    api.consoleSetItemSetupMode.mockResolvedValue(ok(setup()));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: s.startCheck }));
    expect(screen.queryByRole("button", { name: s.approve })).toBeNull();
    const ask = screen.getByRole("alertdialog");
    expect(ask.textContent).toContain(s.askBody.check);
    expect(api.consoleSetItemSetupMode).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: s.startCheck }));
    await waitFor(() => expect(ask.textContent).toContain(s.done.check));
    expect(api.consoleSetItemSetupMode.mock.calls).toEqual([["t1", "check"]]);
  });

  test("an owner reads who approves creating and is not offered it", async () => {
    mount();
    expect(await screen.findByText(s.needsApproval)).toBeTruthy();
    expect(screen.queryByRole("button", { name: s.approve })).toBeNull();
    expect(button(s.turnOff)).toBeTruthy();
  });

  test("a platform admin approves only after ERPNext has answered", async () => {
    me.platformAdmin = true;
    api.consoleGetItemSetup.mockResolvedValue(ok(setup({ lastReport: null })));
    mount();
    expect(await screen.findByText(s.approveAfterAnswer)).toBeTruthy();
    expect(screen.queryByRole("button", { name: s.approve })).toBeNull();
    cleanup();

    api.consoleGetItemSetup.mockResolvedValue(ok(setup()));
    api.platformApproveItemCreation.mockResolvedValue(
      ok({ mode: "create", creationApprovedAt: "2026-12-20T10:00:00Z" }),
    );
    mount();
    fireEvent.click(await screen.findByRole("button", { name: s.approve }));
    const ask = screen.getByRole("alertdialog");
    expect(ask.textContent).toContain(s.askBody.approve);
    fireEvent.click(within(ask).getByRole("button", { name: s.approve }));
    await waitFor(() => expect(ask.textContent).toContain(s.done.approve));
    expect(api.platformApproveItemCreation.mock.calls).toEqual([["t1"]]);
    expect(api.consoleSetItemSetupMode).not.toHaveBeenCalled();
  });

  test("leaving create says the approval is withdrawn and a started request may finish", async () => {
    api.consoleGetItemSetup.mockResolvedValue(
      ok(setup({ mode: "create", creationApprovedAt: "2026-12-20T10:00:00Z" })),
    );
    api.consoleSetItemSetupMode.mockResolvedValue(ok(setup()));
    mount();
    expect(await screen.findByText(s.approvedAt)).toBeTruthy();
    fireEvent.click(button(s.backToCheck));
    const ask = screen.getByRole("alertdialog");
    expect(ask.textContent).toContain(s.mayFinish);
    fireEvent.click(within(ask).getByRole("button", { name: s.backToCheck }));
    await waitFor(() => expect(ask.textContent).toContain(s.done.check));
    expect(api.consoleSetItemSetupMode.mock.calls).toEqual([["t1", "check"]]);
  });

  test("an answer that may have applied offers only Close and reads the setting again", async () => {
    api.consoleSetItemSetupMode.mockRejectedValue(new TypeError("Failed to fetch"));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: s.turnOff }));
    const reads = api.consoleGetItemSetup.mock.calls.length;
    const ask = screen.getByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: s.turnOff }));
    await waitFor(() => expect(within(ask).queryByRole("button", { name: s.turnOff })).toBeNull());
    expect(ask.textContent).not.toContain(s.done.off);
    expect(api.consoleSetItemSetupMode).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.consoleGetItemSetup.mock.calls.length).toBeGreaterThan(reads));
  });

  test("a failed last answer says what stands in the way", async () => {
    const failed = (failureCode: "not_ready" | "read_failed") =>
      ok(setup({ lastReport: { at: "2026-12-20T09:00:00Z", outcome: "failed", failureCode } }));
    api.consoleGetItemSetup.mockResolvedValue(failed("not_ready"));
    mount();
    expect(await screen.findByText(s.notReady)).toBeTruthy();
    cleanup();
    api.consoleGetItemSetup.mockResolvedValue(failed("read_failed"));
    mount();
    expect(await screen.findByText(s.readFailed)).toBeTruthy();
  });
});

describe("the products", () => {
  test("each row says what it needs and names the Items found", async () => {
    mount();
    await screen.findByText("COLA-A");
    expect(row(1).textContent).toContain(s.reasons.unit_unknown.fix);
    expect(row(2).textContent).toContain(s.reasons.several_matches.title);
    expect(row(2).textContent).toContain("(barcode, SKU)");
    expect(within(row(3)).getByRole("link", { name: s.confirmLink }).getAttribute("href")).toBe(
      "/next/books/links?state=suggested",
    );
    // A product that has a link cannot be selected.
    expect(screen.queryByLabelText(s.selectRow("Product 3"))).toBeNull();
  });

  test("a status or reason from a newer server shows its code", async () => {
    api.consoleListItemSetupProducts.mockResolvedValue(
      ok({
        items: [product(4, { status: "needs_decision", reason: "brand_new" as never })],
        nextCursor: null,
      }),
    );
    mount();
    expect(await screen.findByText("brand_new")).toBeTruthy();
    expect(row(4).textContent).toContain(s.unknownValue);
  });

  test("a count opens its products; the reason filter shows only for a decision", async () => {
    mount();
    fireEvent.click(await screen.findByRole("link", { name: `${s.show(s.status.ready)} (1)` }));
    await waitFor(() => expect(lastQuery()).toEqual({ status: "ready" }));
    expect(search).toBe("?status=ready");
    expect(screen.queryByLabelText(s.reasonFilter)).toBeNull();
    fireEvent.change(screen.getByLabelText(s.statusFilter), {
      target: { value: "needs_decision" },
    });
    fireEvent.change(await screen.findByLabelText(s.reasonFilter), {
      target: { value: "several_matches" },
    });
    await waitFor(() =>
      expect(lastQuery()).toEqual({ status: "needs_decision", reason: "several_matches" }),
    );
  });

  test("ask again sends the selected products once and empties the selection", async () => {
    api.consoleAskItemSetupAgain.mockResolvedValue({ status: 204, data: true });
    mount();
    await screen.findByText("COLA-A");
    expect((button(s.askAgain) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(s.selectShown));
    expect(screen.getByText(s.selected(2))).toBeTruthy();
    fireEvent.click(button(s.askAgain));
    expect(await screen.findByText(s.askAgainDone)).toBeTruthy();
    expect(api.consoleAskItemSetupAgain.mock.calls).toEqual([["t1", [id(1), id(2)]]]);
    expect(screen.queryByText(s.selected(2))).toBeNull();
  });

  test("ask again while setup is off says nothing is asked until checking starts", async () => {
    api.consoleGetItemSetup.mockResolvedValue(ok(setup({ mode: "off" })));
    api.consoleAskItemSetupAgain.mockResolvedValue({ status: 204, data: true });
    mount();
    await screen.findByText("COLA-A");
    pick(2);
    fireEvent.click(button(s.askAgain));
    expect(await screen.findByText(s.askAgainOff)).toBeTruthy();
  });

  test("a refused ask-again keeps the selection", async () => {
    api.consoleAskItemSetupAgain.mockResolvedValue(refused(404));
    mount();
    await screen.findByText("COLA-A");
    pick(1);
    fireEvent.click(button(s.askAgain));
    expect(await screen.findByText(/req-404/)).toBeTruthy();
    expect(screen.getByText(s.selected(1))).toBeTruthy();
    expect(screen.queryByText(s.askAgainDone)).toBeNull();
  });

  test("a unit is for products with none: an empty one is refused, a typed one is trimmed", async () => {
    api.consoleChooseItemSetupUnit.mockResolvedValue({ status: 204, data: true });
    mount();
    await screen.findByText("COLA-A");
    pick(1);
    pick(2);
    expect((button(s.chooseUnit) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(s.unitNotTaken)).toBeTruthy();
    pick(2);
    fireEvent.click(button(s.chooseUnit));
    const sheet = screen.getByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: s.chooseUnit }));
    expect(within(sheet).getByText(s.unitError(32))).toBeTruthy();
    expect(api.consoleChooseItemSetupUnit).not.toHaveBeenCalled();
    fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: " قطعة " } });
    fireEvent.click(within(sheet).getByRole("button", { name: s.chooseUnit }));
    await waitFor(() => expect(sheet.textContent).toContain(s.unitDone));
    expect(api.consoleChooseItemSetupUnit.mock.calls).toEqual([["t1", [id(1)], "قطعة"]]);
  });

  test("more than 100 selected products are not sent", async () => {
    const many = Array.from({ length: 101 }, (_, i) =>
      product(i, { productId: `p-${i}`, name: `Many ${i}` }),
    );
    api.consoleListItemSetupProducts.mockResolvedValue(ok({ items: many, nextCursor: null }));
    mount();
    await screen.findByText("Many 100");
    fireEvent.click(screen.getByLabelText(s.selectShown));
    expect(screen.getByRole("alert").textContent).toBe(s.tooMany(100));
    expect((button(s.askAgain) as HTMLButtonElement).disabled).toBe(true);
  });
});

test("a member limited to some stores is not offered the view and nothing is read", async () => {
  mount("/next/books/setup", true);
  await waitFor(() => expect(screen.queryByText(s.settingTitle)).toBeNull());
  expect(screen.queryByRole("link", { name: "Item setup" })).toBeNull();
  expect(api.consoleGetItemSetup).not.toHaveBeenCalled();
});
