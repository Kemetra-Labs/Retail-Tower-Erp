import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const count = vi.hoisted(() => ({
  listCountSessions: vi.fn(),
  getCountSession: vi.fn(),
  createCountSession: vi.fn(),
  recordCountObservations: vi.fn(),
  takeCountCut: vi.fn(),
  submitCountSession: vi.fn(),
  listCountVarianceLines: vi.fn(),
  requestCountRecount: vi.fn(),
  approveCountSession: vi.fn(),
  cancelCountSession: vi.fn(),
  listCountLateEventFindings: vi.fn(),
  getCountSelfApprovalSetting: vi.fn(),
  setCountSelfApprovalSetting: vi.fn(),
  getCountSessionsSetting: vi.fn(),
  setCountSessionsSetting: vi.fn(),
}));
vi.mock("@/lib/count-session-queries", () => count);
const inv = {
  listStockLocations: vi.fn(),
  getOnHand: vi.fn(),
  listStoreMovements: vi.fn(),
  listTrackingIdentities: vi.fn(),
};
vi.mock("@/lib/inventory-queries", () => ({
  listStockLocations: (...a: unknown[]) => inv.listStockLocations(...a),
  getOnHand: (...a: unknown[]) => inv.getOnHand(...a),
  listStoreMovements: (...a: unknown[]) => inv.listStoreMovements(...a),
  listTrackingIdentities: (...a: unknown[]) => inv.listTrackingIdentities(...a),
}));
const catalog = { consoleListCatalogProducts: vi.fn(), consoleGetCatalogProduct: vi.fn() };
vi.mock("@/lib/catalog-queries", () => ({
  consoleListCatalogProducts: (...a: unknown[]) => catalog.consoleListCatalogProducts(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => catalog.consoleGetCatalogProduct(...a),
}));
const people = vi.fn();
vi.mock("@/lib/people-queries", () => ({
  consoleListPeopleNames: (...a: unknown[]) => people(...a),
}));
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a) };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { CountSessionDetail } from "@/count-sessions/CountSessionPage";
import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";

const STORE = "0190f000-0000-7000-8000-0000000007a1";
const SESSION = "0190f000-0000-7000-8000-0000000008a1";
const P1 = "0190f000-0000-7000-8000-0000000009a1";
const AR_SUBMIT = "إرسال الجرد للمراجعة";
const P2 = "0190f000-0000-7000-8000-0000000009a2";
const P3 = "0190f000-0000-7000-8000-0000000009a3";
const LOC = "0190f000-0000-7000-8000-0000000007d1";
const ME = "0190f000-0000-7000-8000-0000000000a1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";

function ctx(role: string | null = "owner") {
  return {
    context: {
      user: { id: ME, display_name: "Amal Saleh" },
      active_tenant: { id: "t1", name: "Northstar Retail" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role }],
    },
    switchTenant: () => {},
    switchStore: () => {},
    clearStore: () => {},
  };
}

const ok = <T,>(data: T) => ({ status: 200, data });
const page = (items: unknown[], nextCursor: string | null = null) => ok({ items, nextCursor });
const conflict = (code: string) => ({
  status: 409,
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION,
    storeId: STORE,
    state: "open",
    scope: { kind: "products", productIds: [P1, P2] },
    note: null,
    cut: null,
    openedBy: ME,
    openedAt: "2026-11-16T08:00:00Z",
    counterIds: [],
    submittedBy: null,
    submittedAt: null,
    approval: null,
    cancellation: null,
    lateEventFindingCount: 0,
    updatedAt: "2026-11-16T08:00:00Z",
    ...overrides,
  };
}

const CUT = { watermark: "wm-0001", cutAt: "2026-11-16T08:15:00Z", takenBy: ME };

function line(productId: string, overrides: Record<string, unknown> = {}) {
  return {
    productId,
    lineVersion: "1",
    stockingUnit: "kg",
    expectedQuantity: "10.0000",
    countedQuantity: "7.0000",
    varianceQuantity: "-3.0000",
    flags: [],
    acknowledgementRequired: false,
    acknowledgement: null,
    refusal: null,
    erpChange: null,
    observations: [{ locationId: LOC, inventoryStatus: "sellable", countedQuantity: "7.0000" }],
    ...overrides,
  };
}
const flagged = (id: string, version = "1") =>
  line(id, { lineVersion: version, flags: ["divergence"], acknowledgementRequired: true });

function renderDetail() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[`/inventory/stores/${STORE}/counts/${SESSION}`]}>
        <Routes>
          <Route
            path="/inventory/stores/:storeId/counts/:sessionId"
            element={<CountSessionDetail />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  for (const fn of [...Object.values(count), ...Object.values(inv)]) fn.mockReset();
  for (const fn of Object.values(catalog)) fn.mockReset();
  people.mockReset();
  listStores.mockReset();
  activeContext.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx("owner"));
  listStores.mockResolvedValue({ status: 200, data: [] });
  people.mockResolvedValue(ok({ items: [] }));
  inv.listStockLocations.mockResolvedValue(
    ok({
      items: [
        {
          id: LOC,
          storeId: STORE,
          code: "MAIN",
          name: "Main shelf",
          kind: "primary",
          isActive: true,
        },
      ],
    }),
  );
  catalog.consoleGetCatalogProduct.mockImplementation(async (id: string) =>
    ok({ summary: { productId: id, name: id === P1 ? "Olive oil" : id === P2 ? "Rice" : "Tea" } }),
  );
  catalog.consoleListCatalogProducts.mockResolvedValue(
    ok({
      items: [
        { productId: P1, name: "Olive oil", primarySku: "OIL-1", trackingMode: "none" },
        { productId: P3, name: "Tea", primarySku: null, trackingMode: "batch" },
      ],
      nextCursor: null,
    }),
  );
  count.listCountSessions.mockResolvedValue(page([]));
  count.getCountSession.mockResolvedValue(ok(session()));
  count.listCountVarianceLines.mockResolvedValue(page([]));
  count.listCountLateEventFindings.mockResolvedValue(page([]));
  count.getCountSelfApprovalSetting.mockResolvedValue(
    ok({ enabled: false, reason: null, changedAt: null, changedBy: null }),
  );
  count.getCountSessionsSetting.mockResolvedValue(
    ok({
      enabled: false,
      changedAt: null,
      changedBy: null,
      readinessMet: true,
      unmetReadiness: [],
    }),
  );
});
afterEach(cleanup);

// --- List and open ----------------------------------------------------------------------

// --- Blind capture, cut, submit ---------------------------------------------------------------

describe("blind capture, Count Cut and submit (RT-1425)", () => {
  // Counting starts after the cut (RTV-37); a test of the cut itself starts from an open session.
  beforeEach(() => {
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
  });

  test("before the cut there is no count form, only the step to take the cut", async () => {
    count.getCountSession.mockResolvedValue(ok(session()));
    renderDetail();
    expect(await screen.findByRole("button", { name: "Take the Count Cut" })).toBeDefined();
    expect(screen.getByText(/Take it first, then count/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Record count" })).toBeNull();
  });

  async function capture(quantity = "7.5", unit = "kg") {
    await screen.findByRole("heading", { name: "Counting" });
    await waitFor(() =>
      expect(screen.getByLabelText("Stock location").textContent).toContain("Main shelf"),
    );
    fireEvent.change(screen.getByLabelText("Product"), { target: { value: P1 } });
    fireEvent.change(screen.getByLabelText("Stock location"), { target: { value: LOC } });
    fireEvent.change(screen.getByLabelText("Counted quantity"), { target: { value: quantity } });
    fireEvent.change(screen.getByLabelText("Counted unit"), { target: { value: unit } });
    fireEvent.click(screen.getByRole("button", { name: "Record count" }));
  }

  test("records a position with an Idempotency-Key and never reads expected quantities", async () => {
    count.recordCountObservations.mockResolvedValue(
      ok({
        sessionId: SESSION,
        observations: [
          {
            productId: P1,
            locationId: LOC,
            inventoryStatus: "sellable",
            countedQuantity: "7.5",
            stockingUnit: "kg",
            countedBy: ME,
            countedAt: "2026-11-16T08:05:00Z",
          },
        ],
      }),
    );
    renderDetail();
    await capture();
    await waitFor(() => expect(count.recordCountObservations).toHaveBeenCalledTimes(1));
    const [storeId, sessionId, observations, key] = count.recordCountObservations.mock.calls[0];
    expect([storeId, sessionId]).toEqual([STORE, SESSION]);
    expect(observations).toEqual([
      {
        productId: P1,
        locationId: LOC,
        inventoryStatus: "sellable",
        countedQuantity: "7.5",
        stockingUnit: "kg",
      },
    ]);
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
    const recorded = await screen.findByTestId("count-recorded");
    expect(recorded.textContent).toContain("7.5");
    const coverage = screen.getByTestId("count-coverage");
    expect(within(coverage).getByText("Count recorded")).toBeDefined();
    expect(within(coverage).getByText("No count recorded")).toBeDefined();
    // Blind: no on-hand read, no variance column, no expected quantity anywhere.
    expect(inv.getOnHand).not.toHaveBeenCalled();
    expect(inv.listStoreMovements).not.toHaveBeenCalled();
    expect(count.listCountVarianceLines).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/Expected when counted/);
  });

  test("counting the same position again replaces its row instead of adding a second", async () => {
    const echo = (q: string) =>
      ok({
        sessionId: SESSION,
        observations: [
          {
            productId: P1,
            locationId: LOC,
            inventoryStatus: "sellable",
            countedQuantity: q,
            stockingUnit: "kg",
            countedBy: ME,
            countedAt: "2026-11-16T08:05:00Z",
          },
        ],
      });
    count.recordCountObservations.mockResolvedValueOnce(echo("5")).mockResolvedValueOnce(echo("8"));
    renderDetail();
    await capture("5");
    await waitFor(() => expect(screen.getByTestId("count-recorded").textContent).toContain("5"));
    fireEvent.change(screen.getByLabelText("Counted quantity"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Record count" }));
    await waitFor(() => expect(count.recordCountObservations).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(within(screen.getByTestId("count-recorded")).getAllByRole("listitem")).toHaveLength(1),
    );
    expect(screen.getByTestId("count-recorded").textContent).toContain("8");
    expect(screen.getByTestId("count-recorded").textContent).not.toMatch(/\b5\b/);
  });

  const echoOne = (q: string) =>
    ok({
      sessionId: SESSION,
      observations: [
        {
          productId: P1,
          locationId: LOC,
          inventoryStatus: "sellable",
          countedQuantity: q,
          stockingUnit: "kg",
          countedBy: ME,
          countedAt: "2026-11-16T08:05:00Z",
        },
      ],
    });

  test("a pending capture never clears a newer quantity the counter typed meanwhile", async () => {
    let release: (v: unknown) => void = () => {};
    count.recordCountObservations.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    renderDetail();
    await capture("5");
    await waitFor(() => expect(count.recordCountObservations).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("Counted quantity"), { target: { value: "9" } });
    release(echoOne("5"));
    await screen.findByText("Count recorded.");
    expect((screen.getByLabelText("Counted quantity") as HTMLInputElement).value).toBe("9");
  });

  test("an unchanged quantity is cleared once the count is recorded", async () => {
    count.recordCountObservations.mockResolvedValue(echoOne("5"));
    renderDetail();
    await capture("5");
    await screen.findByText("Count recorded.");
    expect((screen.getByLabelText("Counted quantity") as HTMLInputElement).value).toBe("");
  });

  test("submit waits for an in-flight capture write", async () => {
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    let release: (v: unknown) => void = () => {};
    count.recordCountObservations.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    renderDetail();
    const submit = await screen.findByRole("button", { name: "Submit for review" });
    expect(submit.hasAttribute("disabled")).toBe(false);
    await capture("5");
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(true));
    release(echoOne("5"));
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
  });

  test("the capture controls have unique ids", async () => {
    renderDetail();
    await screen.findByRole("heading", { name: "Counting" });
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(screen.getByLabelText("Status", { selector: "select" })).toBeDefined();
  });

  test("another session starts clean: nothing recorded in the last one is carried over", async () => {
    const OTHER = "0190f000-0000-7000-8000-0000000008b9";
    count.getCountSession.mockImplementation(async (_s: string, id: string) =>
      ok(session({ id, state: "cut_taken", cut: CUT })),
    );
    count.recordCountObservations.mockResolvedValue(echoOne("5"));
    function GoOther() {
      const navigate = useNavigate();
      return (
        <button
          type="button"
          onClick={() => navigate(`/inventory/stores/${STORE}/counts/${OTHER}`)}
        >
          go other
        </button>
      );
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[`/inventory/stores/${STORE}/counts/${SESSION}`]}>
          <GoOther />
          <Routes>
            <Route
              path="/inventory/stores/:storeId/counts/:sessionId"
              element={<CountSessionDetail />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await capture("5");
    expect((await screen.findByTestId("count-recorded")).textContent).toContain("5");
    fireEvent.click(screen.getByRole("button", { name: "go other" }));
    await waitFor(() => expect(count.getCountSession.mock.calls.at(-1)?.[1]).toBe(OTHER));
    await waitFor(() =>
      expect(screen.getByText("Nothing recorded in this visit yet.")).toBeDefined(),
    );
  });

  test("an invalid quantity is refused before any request, with a field error", async () => {
    renderDetail();
    await capture("-1");
    expect(await screen.findByText(/Enter a quantity of zero or more/)).toBeDefined();
    expect(count.recordCountObservations).not.toHaveBeenCalled();
  });

  test("a submit that is not ready yet is persistent text with the typed code and request id; nothing claims success", async () => {
    count.submitCountSession.mockResolvedValue(conflict("count_cut_barrier_not_met"));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
    const outcome = await screen.findByTestId("count-outcome");
    expect(outcome.textContent).toContain("The count cannot be submitted yet");
    expect(outcome.textContent).toContain("Your counts are kept");
    expect(outcome.textContent).toContain("count_cut_barrier_not_met");
    expect(outcome.textContent).toContain(REQUEST_ID);
    expect(screen.queryByText("Awaiting approval")).toBeNull();
    // A retry of the same intent sends the command again.
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    await waitFor(() => expect(count.submitCountSession).toHaveBeenCalledTimes(2));
    // A terminal 409 settles the key, so the retry is a new action.
    expect(count.submitCountSession.mock.calls[0][2]).not.toBe(
      count.submitCountSession.mock.calls[1][2],
    );
  });

  test("a cut that succeeds re-reads the session and offers submit", async () => {
    count.takeCountCut.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    count.getCountSession
      .mockResolvedValueOnce(ok(session()))
      .mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Take the Count Cut" }));
    expect(await screen.findByRole("button", { name: "Submit for review" })).toBeDefined();
    expect(screen.getByText("wm-0001")).toBeDefined();
  });

  test("submit sends the command with a key and shows a refusal when counts are missing", async () => {
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    count.submitCountSession.mockResolvedValue(conflict("count_session_not_in_state"));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
    const outcome = await screen.findByTestId("count-outcome");
    expect(outcome.textContent).toContain("not available in the session's current status");
    expect(count.submitCountSession.mock.calls[0][2]).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test("a lost answer is reported as unknown and the retry reuses the Idempotency-Key", async () => {
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    count.submitCountSession.mockRejectedValueOnce(new Error("network"));
    count.submitCountSession.mockResolvedValue(ok(session({ state: "submitted", cut: CUT })));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
    expect(await screen.findByText(/not known whether the request was applied/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    await waitFor(() => expect(count.submitCountSession).toHaveBeenCalledTimes(2));
    expect(count.submitCountSession.mock.calls[0][2]).toBe(
      count.submitCountSession.mock.calls[1][2],
    );
  });

  test("cancel names its consequence, needs a reason, and sends it", async () => {
    count.cancelCountSession.mockResolvedValue(ok(session({ state: "cancelled" })));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel this count session" }));
    expect(screen.getByText(/A cancelled session cannot be reopened/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Confirm cancel" }));
    expect(await screen.findByText("Write the reason for cancelling.")).toBeDefined();
    expect(count.cancelCountSession).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Reason for cancelling"), {
      target: { value: "Wrong aisle" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm cancel" }));
    await waitFor(() => expect(count.cancelCountSession).toHaveBeenCalledTimes(1));
    expect(count.cancelCountSession.mock.calls[0].slice(0, 3)).toEqual([
      STORE,
      SESSION,
      "Wrong aisle",
    ]);
  });
});

describe("Count Cut blockers, not-enabled state and the owner setting (RT-1425)", () => {
  const DEVICE = "0190f000-0000-7000-8000-0000000000d1";

  const blockedBy = (reason: string) => ({
    status: 409,
    error: {
      error: {
        code: "count_cut_barrier_not_met",
        message: "server words",
        request_id: REQUEST_ID,
        details: {
          devices: [{ deviceId: DEVICE, reason }],
          warehouses: [{ warehouseRef: "Stores - RT", reason: "import_not_past_cut" }],
        },
      },
    },
  });

  test.each([
    ["en", "owner", "must be recorded or closed first", "Open sales the till could not send"],
    [
      "en",
      "tenant_admin",
      "must be recorded or closed first",
      "Open sales the till could not send",
    ],
    ["en", "store_manager", "Ask an owner or a tenant admin", null],
    ["ar", "owner", "تسجيل البيع الذي تعذّر إرساله", "افتح المبيعات التي تعذّر إرسالها من الجهاز"],
    [
      "ar",
      "tenant_admin",
      "تسجيل البيع الذي تعذّر إرساله",
      "افتح المبيعات التي تعذّر إرسالها من الجهاز",
    ],
    ["ar", "store_manager", "اطلب ذلك من المالك أو مدير المؤسسة", null],
  ] as const)(
    "a refused sale says what to do (RTV-38): %s, %s",
    async (locale, role, text, link) => {
      setLocale(locale);
      activeContext.mockReturnValue(ctx(role));
      count.submitCountSession.mockResolvedValue(blockedBy("queue_pending"));
      count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
      renderDetail();
      fireEvent.click(
        await screen.findByRole("button", {
          name: locale === "en" ? "Submit for review" : AR_SUBMIT,
        }),
      );
      const hint = await screen.findByTestId("count-refused-sales");
      expect(hint.textContent).toContain(text);
      const anchor = within(hint).queryByRole("link");
      expect(anchor?.textContent ?? null).toBe(link);
      expect(anchor?.getAttribute("href") ?? null).toBe(link && "/next/books/refused");
    },
  );

  test("a till that only has not reported gets no refused-sale advice (RTV-38)", async () => {
    count.submitCountSession.mockResolvedValue(blockedBy("stale_heartbeat"));
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
    await screen.findByTestId("count-blockers");
    expect(screen.queryByTestId("count-refused-sales")).toBeNull();
  });

  test("a submit refusal lists the blocking devices and warehouses with their reasons", async () => {
    count.submitCountSession.mockResolvedValue(blockedBy("queue_pending"));
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
    const blockers = await screen.findByTestId("count-blockers");
    expect(blockers.textContent).toContain(DEVICE);
    expect(blockers.textContent).toContain("is not settled yet");
    expect(blockers.textContent).toContain("a sale it could not send is still open");
    expect(blockers.textContent).toContain("Stores - RT");
    expect(blockers.textContent).toContain("No completed stock import covers the last count yet");
    expect(screen.getByTestId("count-outcome").textContent).toContain("Your counts are kept");
  });

  test("a submit refusal without details still shows the typed refusal and no blocker list", async () => {
    count.submitCountSession.mockResolvedValue(conflict("count_cut_barrier_not_met"));
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
    await screen.findByTestId("count-outcome");
    expect(screen.queryByTestId("count-blockers")).toBeNull();
  });
});

// --- Activation (RT-1423) ---------------------------------------------------------------------

// --- Variance review, acknowledgement, recount, approval ------------------------------------------

describe("variance review and approval (RT-1425)", () => {
  const submitted = () =>
    session({ state: "submitted", cut: CUT, counterIds: ["other"], submittedBy: "other" });

  test.each([
    ["en", "a shortage alone does not mean goods are missing"],
    ["ar", "النقص وحده لا يعني أن بضاعة مفقودة"],
  ] as const)("a first count is not proof of missing goods (RTV-38): %s", async (locale, text) => {
    setLocale(locale);
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines.mockResolvedValue(page([line(P1)]));
    renderDetail();
    expect(await screen.findByText(new RegExp(text))).toBeTruthy();
  });

  test("shows the exact expected, counted and variance with flags and per-position counts", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines.mockResolvedValue(page([flagged(P1), line(P2)]));
    renderDetail();
    const rows = await screen.findAllByTestId("count-line");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("10.0000");
    expect(rows[0].textContent).toContain("7.0000");
    expect(within(rows[0]).getByTestId("count-variance").textContent).toBe("-3.0000");
    expect(rows[0].textContent).toContain("Differs from ERPNext");
    expect(rows[0].textContent).toContain("Main shelf");
    expect(rows[0].textContent).toContain("Olive oil");
  });

  test.each([
    ["en", "approving lowers ERPNext's stock by", "1 line may change ERPNext's stock"],
    ["ar", "الاعتماد سيخفض رصيد ERPNext بمقدار", "سطر واحد قد يغيّر رصيد ERPNext"],
  ] as const)(
    "a line that agrees but changes ERPNext says so, and Approve is preceded by the count: %s (RTV-41)",
    async (locale, text, summary) => {
      setLocale(locale);
      count.getCountSession.mockResolvedValue(ok(submitted()));
      count.listCountVarianceLines.mockResolvedValue(
        page([
          line(P1, {
            varianceQuantity: "0.000000",
            erpChange: { quantity: "-2.000000", reasons: ["switch_difference"] },
          }),
          line(P2),
        ]),
      );
      renderDetail();
      const notice = await screen.findByTestId("count-erp-change");
      expect(notice.textContent).toContain(text);
      expect(notice.textContent).toContain("2.000000 kg");
      expect(screen.getByTestId("count-erp-lines").textContent).toContain(summary);
    },
  );

  test("approval needs every flagged line acknowledged, then sends each lineVersion with a key", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines.mockResolvedValue(page([flagged(P1, "4"), line(P2)]));
    count.approveCountSession.mockResolvedValue(ok(session({ state: "approved" })));
    renderDetail();
    const approve = await screen.findByRole("button", { name: "Approve the count" });
    await waitFor(() =>
      expect(screen.getByTestId("count-ack-progress").textContent).toContain("1 flagged line"),
    );
    expect(approve.getAttribute("disabled")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Confirm review of Olive oil"));
    await waitFor(() => expect(approve.getAttribute("disabled")).toBeNull());
    fireEvent.click(approve);
    await waitFor(() => expect(count.approveCountSession).toHaveBeenCalledTimes(1));
    const [storeId, sessionId, body, key] = count.approveCountSession.mock.calls[0];
    expect([storeId, sessionId]).toEqual([STORE, SESSION]);
    expect(body).toEqual({ acknowledgements: [{ productId: P1, lineVersion: "4" }] });
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test("every page of lines is loaded before approval is possible", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines
      .mockResolvedValueOnce(page([line(P1)], "next"))
      .mockResolvedValueOnce(page([flagged(P2)]));
    renderDetail();
    await waitFor(() => expect(count.listCountVarianceLines).toHaveBeenCalledTimes(2));
    expect(count.listCountVarianceLines.mock.calls[1][2]).toEqual({ cursor: "next" });
    expect(await screen.findAllByTestId("count-line")).toHaveLength(2);
    const approve = screen.getByRole("button", { name: "Approve the count" });
    // The second page's flagged line is not acknowledged yet.
    expect(approve.getAttribute("disabled")).not.toBeNull();
  });

  test("the page walk asks for each cursor once, in order, with no overlapping fetch", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines
      .mockResolvedValueOnce(page([line(P1)], "a"))
      .mockResolvedValueOnce(page([line(P2)], "b"))
      .mockResolvedValueOnce(page([line(P3)]));
    renderDetail();
    await waitFor(() => expect(screen.getAllByTestId("count-line")).toHaveLength(3));
    const queries = count.listCountVarianceLines.mock.calls.map((c) => c[2]);
    expect(queries).toEqual([{}, { cursor: "a" }, { cursor: "b" }]);
  });

  test("a line the server refuses cannot be acknowledged into posting and shows why", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines.mockResolvedValue(
      page([
        line(P1, {
          flags: ["unmapped"],
          acknowledgementRequired: true,
          refusal: { code: "count_line_unmapped", message: "x" },
        }),
      ]),
    );
    renderDetail();
    const row = await screen.findByTestId("count-line");
    expect(row.textContent).toContain("not mapped to an ERPNext item");
    expect(row.textContent).toContain("Will not post");
    expect(within(row).queryByLabelText(/Confirm review of/)).toBeNull();
    // The rest proceeds: a refused line does not block approval.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Approve the count" }).getAttribute("disabled"),
      ).toBeNull(),
    );
  });

  test("a stale line refusal re-reads the lines and drops the acknowledgement", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines
      .mockResolvedValueOnce(page([flagged(P1, "1")]))
      .mockResolvedValue(page([flagged(P1, "2")]));
    count.approveCountSession.mockResolvedValue(conflict("count_line_version_stale"));
    renderDetail();
    fireEvent.click(await screen.findByLabelText("Confirm review of Olive oil"));
    fireEvent.click(screen.getByRole("button", { name: "Approve the count" }));
    const outcome = await screen.findByTestId("count-outcome");
    expect(outcome.textContent).toContain("A line changed after you reviewed it");
    await waitFor(() => expect(count.listCountVarianceLines).toHaveBeenCalledTimes(2));
    const box = (await screen.findByLabelText("Confirm review of Olive oil")) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(false));
    expect(
      screen.getByRole("button", { name: "Approve the count" }).getAttribute("disabled"),
    ).not.toBeNull();
  });

  test("the separate-approver refusal is the server's: the viewer's part is only advised, never blocked", async () => {
    count.getCountSession.mockResolvedValue(
      ok(session({ state: "submitted", cut: CUT, counterIds: [ME], submittedBy: ME })),
    );
    count.listCountVarianceLines.mockResolvedValue(page([line(P1)]));
    count.approveCountSession.mockResolvedValue(conflict("count_approver_conflict"));
    renderDetail();
    expect(await screen.findByTestId("count-took-part")).toBeDefined();
    const approve = await screen.findByRole("button", { name: "Approve the count" });
    await waitFor(() => expect(approve.getAttribute("disabled")).toBeNull());
    fireEvent.click(approve);
    const outcome = await screen.findByTestId("count-outcome");
    expect(outcome.textContent).toContain("cannot approve, unless the tenant owner enabled");
    expect(outcome.textContent).toContain("count_approver_conflict");
  });

  test("recount needs a reason and sends the chosen products back", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines.mockResolvedValue(page([line(P1), line(P2)]));
    count.requestCountRecount.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    renderDetail();
    fireEvent.click(await screen.findByLabelText("Recount Olive oil"));
    const send = screen.getByRole("button", { name: "Recount 1 product" });
    fireEvent.click(send);
    expect(await screen.findByText("Write the reason for the recount.")).toBeDefined();
    expect(count.requestCountRecount).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Reason for the recount"), {
      target: { value: "Looks short" },
    });
    fireEvent.click(send);
    await waitFor(() => expect(count.requestCountRecount).toHaveBeenCalledTimes(1));
    const [, , body, key] = count.requestCountRecount.mock.calls[0];
    expect(body).toEqual({ productIds: [P1], reason: "Looks short" });
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test.each([
    ["submitted", /Count it again; if it is skipped again/],
    ["approved", /start a new count for this product once its waiting sales are processed/],
  ])(
    "a skipped product is counted at the top and says why and what to do (%s)",
    async (state, next) => {
      count.getCountSession.mockResolvedValue(ok(session({ state, cut: CUT })));
      count.listCountVarianceLines.mockResolvedValue(
        page([
          line(P1, { refusal: { code: "count_line_movement_unclear", message: "x" } }),
          line(P2),
        ]),
      );
      renderDetail();
      expect((await screen.findByTestId("count-skipped")).textContent).toContain(
        "1 product is skipped: this count does not change its stock.",
      );
      const [skipped] = screen.getAllByTestId("count-line");
      expect(skipped.textContent).toMatch(next);
      expect(skipped.textContent).toContain("Will not post");
    },
  );

  test("a failed lines read says so and offers a retry; the session facts stay", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines.mockResolvedValue({ status: 500 });
    renderDetail();
    expect(await screen.findByText("Variances could not be loaded.")).toBeDefined();
    expect(screen.getByRole("heading", { name: "Status" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Approve the count" })).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Approve the count" }).getAttribute("disabled"),
    ).not.toBeNull();
  });
});

// --- Approval marker, ERP status, late events -------------------------------------------------------

describe("approval marker, ERP status and late events (RT-1425)", () => {
  const approval = (selfApproved: boolean) => ({
    approvedBy: ME,
    approvedAt: "2026-11-16T09:30:00Z",
    policy: selfApproved ? "small_merchant_exception" : "strict_separation",
    selfApproved,
  });

  test("a self-approved session carries a visible badge and the exception policy text", async () => {
    count.getCountSession.mockResolvedValue(
      ok(session({ state: "approved", cut: CUT, approval: approval(true) })),
    );
    count.listCountVarianceLines.mockResolvedValue(page([line(P1)]));
    renderDetail();
    const marker = await screen.findByTestId("count-self-approved");
    expect(marker.textContent).toContain("Self-approved");
    expect(screen.getByText(/Small-shop exception/)).toBeDefined();
  });

  test("a separately approved session has no self-approval marker", async () => {
    count.getCountSession.mockResolvedValue(
      ok(session({ state: "approved", cut: CUT, approval: approval(false) })),
    );
    renderDetail();
    expect(await screen.findByText(/Approved by another person/)).toBeDefined();
    expect(screen.queryByTestId("count-self-approved")).toBeNull();
  });

  test.each([
    ["posting", /being posted to ERPNext/],
    ["confirmed", /This count is complete/],
    ["needs_attention", /needs attention: the posting was rejected/],
  ])("ERP status %s is rendered from the server state only", async (state, text) => {
    count.getCountSession.mockResolvedValue(
      ok(session({ state, cut: CUT, approval: approval(false) })),
    );
    renderDetail();
    const panel = await screen.findByTestId("count-erp-status");
    // A status banner mounts empty and fills on the next task (live-region rule).
    await waitFor(() => expect(panel.textContent).toMatch(text));
  });

  test("a count refused because ERPNext's time zone changed says to count again (RTV-70)", async () => {
    const refused = { state: "needs_attention", cut: CUT, approval: approval(false) } as const;
    count.getCountSession.mockResolvedValue(
      ok(session({ ...refused, postingRefusal: { code: "site_timezone_changed" } })),
    );
    renderDetail();
    const panel = await screen.findByTestId("count-zone-refused");
    await waitFor(() => expect(panel.textContent).toMatch(/then start a new count/));
    cleanup();
    // A code this console does not know is left to the general status line.
    count.getCountSession.mockResolvedValue(
      ok(session({ ...refused, postingRefusal: { code: "something_new" } })),
    );
    renderDetail();
    await screen.findByTestId("count-erp-status");
    expect(screen.queryByTestId("count-zone-refused")).toBeNull();
  });

  test("no ERP status line, no activation toggle and no resolve action appear before approval", async () => {
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    renderDetail();
    await screen.findByRole("heading", { name: "Status" });
    expect(screen.queryByTestId("count-erp-status")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: /resolve|activate|compensat/i })).toBeNull();
  });

  test("late findings list the assessment, risk and linked event, with no resolve action", async () => {
    count.getCountSession.mockResolvedValue(
      ok(
        session({
          state: "needs_attention",
          cut: CUT,
          approval: approval(false),
          lateEventFindingCount: 1,
        }),
      ),
    );
    count.listCountVarianceLines.mockResolvedValue(page([line(P1)]));
    count.listCountLateEventFindings.mockResolvedValue(
      page([
        {
          id: "0190f000-0000-7000-8000-0000000006f1",
          sessionId: SESSION,
          productId: P1,
          assessment: "overstated",
          quantity: "2.0000",
          linkedEvent: {
            eventType: "sale",
            reference: "SALE-77",
            sourceSystem: "pos",
            externalId: "ext-1",
            effectId: null,
          },
          oversellRisk: true,
          erpStamp: "2026-11-16T08:10:00Z",
          detectedAt: "2026-11-16T09:40:00Z",
          detectedInState: "approved",
        },
      ]),
    );
    renderDetail();
    const table = await screen.findByRole("table", { name: /Late event findings/ });
    expect(table.textContent).toContain("The count overstates availability");
    expect(table.textContent).toContain("Oversell risk");
    expect(table.textContent).toContain("SALE-77");
    expect(table.textContent).toContain("2.0000");
    expect(screen.queryByRole("button", { name: /resolve/i })).toBeNull();
  });

  function lateFinding(overrides: Record<string, unknown> = {}) {
    return {
      id: "0190f000-0000-7000-8000-0000000006f1",
      sessionId: SESSION,
      productId: P1,
      assessment: "overstated",
      quantity: "2.0000",
      linkedEvent: {
        eventType: "sale",
        reference: "SALE-77",
        sourceSystem: "pos",
        externalId: "ext-1",
        effectId: "0190f000-0000-7000-8000-0000000007f1",
      },
      oversellRisk: true,
      erpStamp: "2026-11-16T08:10:00Z",
      detectedAt: "2026-11-16T09:40:00Z",
      detectedInState: "approved",
      compensation: null,
      settledBySessionId: null,
      ...overrides,
    };
  }

  async function renderFindings(finding: Record<string, unknown>) {
    count.getCountSession.mockResolvedValue(
      ok(
        session({
          state: "needs_attention",
          cut: CUT,
          approval: approval(false),
          lateEventFindingCount: 1,
        }),
      ),
    );
    count.listCountLateEventFindings.mockResolvedValue(page([finding]));
    renderDetail();
    return await screen.findByRole("table", { name: /Late event findings/ });
  }

  test("an unsettled late finding says to count the product again (RTV-43)", async () => {
    const table = await renderFindings(lateFinding());
    expect(table.textContent).toContain("Count this product again");
  });

  test("a finding settled by a later count links to that count (RTV-43)", async () => {
    const later = "0190f000-0000-7000-8000-0000000000e9";
    const table = await renderFindings(lateFinding({ settledBySessionId: later }));
    const link = within(table).getByRole("link", { name: "Put right by a later count" });
    expect(link.getAttribute("href")).toBe(`/inventory/stores/${STORE}/counts/${later}`);
    expect(table.textContent).not.toContain("Count this product again");
  });

  test("a compensated finding does not ask for another count (RTV-43)", async () => {
    const table = await renderFindings(
      lateFinding({
        compensation: {
          movementId: "0190f000-0000-7000-8000-0000000008f1",
          resolvedAt: "2026-11-16T10:00:00Z",
          resolvedBy: ME,
        },
      }),
    );
    expect(table.textContent).toContain("Corrected by a stock movement");
    expect(table.textContent).not.toContain("Count this product again");
  });

  test("a sale without a stock movement says its quantity is as sold (RTV-43)", async () => {
    const base = lateFinding();
    const table = await renderFindings({
      ...base,
      linkedEvent: { ...base.linkedEvent, effectId: null },
    });
    expect(table.textContent).toContain("No stock movement: quantity as sold");
  });

  test.each([
    ["uom_mismatch", "ERPNext did not take this line."],
    ["reconciliation_required", "It is not certain that ERPNext took this line."],
    ["retry_budget_exhausted", "It is not certain that ERPNext took this line."],
  ])("a line shows why ERPNext refused it (%s, RTV-43)", async (code, lead) => {
    count.getCountSession.mockResolvedValue(
      ok(session({ state: "needs_attention", cut: CUT, approval: approval(false) })),
    );
    count.listCountVarianceLines.mockResolvedValue(
      page([line(P1, { erpRefusal: { code, message: "No valuation rate for OIL-1" } })]),
    );
    renderDetail();
    const note = await screen.findByTestId("count-erp-refusal");
    expect(note.textContent).toContain(lead);
    expect(note.textContent).toContain("No valuation rate for OIL-1");
    expect(note.textContent).toContain(code);
    expect(note.textContent).toContain("count the product again");
  });

  test("a session that is not found reads as not available (non-disclosing)", async () => {
    count.getCountSession.mockResolvedValue({
      status: 404,
      error: { error: { code: "not_found", message: "x", request_id: REQUEST_ID } },
    });
    renderDetail();
    expect(await screen.findByText(/Stock counts are not enabled for this tenant/)).toBeDefined();
  });
});

// --- Arabic and accessibility ----------------------------------------------------------------------

describe("Arabic, keyboard and screen-reader support (RT-1425)", () => {
  test("the review renders in Arabic with machine data isolated LTR", async () => {
    setLocale("ar");
    count.getCountSession.mockResolvedValue(
      ok(session({ state: "submitted", cut: CUT, counterIds: ["other"], submittedBy: "other" })),
    );
    count.listCountVarianceLines.mockResolvedValue(page([flagged(P1)]));
    renderDetail();
    expect(await screen.findByRole("heading", { name: "مراجعة الفروقات" })).toBeDefined();
    const row = await screen.findByTestId("count-line");
    expect(row.textContent).toContain("اختلاف عن ERPNext");
    const variance = within(row).getByTestId("count-variance").querySelector("bdi");
    expect(variance?.getAttribute("dir")).toBe("ltr");
    expect(document.body.textContent).not.toMatch(/counts\.[a-z]+\.[a-z]/);
  });

  test("every capture control has a label and a refusal is announced as an alert", async () => {
    count.submitCountSession.mockResolvedValue(conflict("count_cut_barrier_not_met"));
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    renderDetail();
    await screen.findByRole("heading", { name: "Counting" });
    for (const label of [
      "Product",
      "Stock location",
      "Status",
      "Counted quantity",
      "Counted unit",
    ]) {
      expect(screen.getByLabelText(label, { selector: "input, select" })).toBeDefined();
    }
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    expect(await screen.findByRole("alert")).toBeDefined();
  });
});
