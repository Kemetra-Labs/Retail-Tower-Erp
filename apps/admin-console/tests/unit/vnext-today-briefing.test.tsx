import { setLocale } from "@/i18n/locale";
import { translate } from "@/i18n/translate";
import { createQueryClient } from "@/lib/query";
import { Briefing } from "@/shell/briefing/Briefing";
import { lastFullDay } from "@/shell/briefing/briefingLines";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { catalogAnswerBody } from "./ai-manager-catalog-fixtures";
import { opsAnswerBody } from "./ai-manager-ops-fixtures";
import { answerBody } from "./ai-manager-sales-fixtures";
import { shiftAnswerBody } from "./ai-manager-shift-fixtures";
import { STORE_A, TENANT_ID, stockAnswerBody } from "./ai-manager-stock-fixtures";

/**
 * RTV-67 the morning summary on Today: who gets it, that only a press sends (one request per part,
 * inside one session check), that a part that did not answer never reads as fine, and what is named
 * as left out.
 */
const STORE_B = "0190f000-0000-7000-8000-0000000000b1";
interface Ctx {
  user?: { is_platform_admin?: boolean };
  active_tenant: { id: string };
  active_store: { id: string } | null;
  active_role_code: string;
  memberships: Array<{
    tenant_id: string;
    store_access_kind: "all" | "specific";
    accessible_store_ids: string[];
  }>;
}
let ctx: Ctx;
const confirmTenant = vi.fn(async () => true);
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: { ...ctx, user: { id: "u1", ...ctx.user } },
    confirmTenant,
  }),
}));
let storeRows: Array<{ id: string; name: string; timezone?: string }> = [
  { id: STORE_A, name: "Maadi", timezone: "Africa/Cairo" },
  { id: STORE_B, name: "Nasr City", timezone: "Africa/Cairo" },
];
vi.mock("@/stores/useStoreQueries", async (orig) => ({
  ...(await orig<typeof import("@/stores/useStoreQueries")>()),
  useStoreList: () => ({ result: { kind: "rows", rows: storeRows }, isLoading: false }),
}));
const api = vi.hoisted(() => ({
  sales: vi.fn(),
  shifts: vi.fn(),
  sync: vi.fn(),
  stock: vi.fn(),
  catalog: vi.fn(),
  entitlements: vi.fn(),
}));
vi.mock("@/lib/ai-manager-sales-queries", () => ({ consoleExplainSales: api.sales }));
vi.mock("@/lib/ai-manager-shift-queries", () => ({ consoleExplainShift: api.shifts }));
vi.mock("@/lib/ai-manager-ops-queries", () => ({ consoleExplainOps: api.sync }));
vi.mock("@/lib/ai-manager-stock-queries", () => ({ consoleExplainStock: api.stock }));
vi.mock("@/lib/ai-manager-catalog-queries", () => ({ consoleExplainCatalogQuality: api.catalog }));
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: api.entitlements,
}));
const ASKS = [api.sales, api.shifts, api.sync, api.stock, api.catalog];
const FEATURES = ["sales", "shift", "ops", "stock", "catalog"].map(
  (name) => `ai.manager_${name}.ask_explain`,
);

const t = (key: Parameters<typeof translate>[1]) => translate("en", key);
const ok = (data: unknown) => ({ status: 200, data });
const entitled = (features: readonly string[]) =>
  api.entitlements.mockResolvedValue(
    ok({ features: features.map((featureId) => ({ featureId, availability: "available" })) }),
  );

function member(role: string, kind: "all" | "specific" = "all", grant: string[] = []): Ctx {
  return {
    active_tenant: { id: TENANT_ID },
    active_store: null,
    active_role_code: role,
    memberships: [{ tenant_id: TENANT_ID, store_access_kind: kind, accessible_store_ids: grant }],
  };
}

/** An answer that arrives when the test says so. */
function held() {
  let arrive: (value: unknown) => void = () => {};
  const answer = new Promise((resolve) => {
    arrive = resolve;
  });
  return { answer, arrive };
}

const tree = () => (
  <QueryClientProvider client={client}>
    <MemoryRouter>
      <Briefing />
    </MemoryRouter>
  </QueryClientProvider>
);
let client = createQueryClient();
const mount = () => render(tree());
const find = () => screen.findByText(t("briefing.title"), { selector: "summary" });
const press = (key: Parameters<typeof translate>[1]) =>
  fireEvent.click(screen.getByRole("button", { name: t(key), hidden: true }));
const part = (key: Parameters<typeof translate>[1]) => {
  const item = screen.getByRole("heading", { name: t(key), hidden: true }).closest("li");
  if (!item) throw new Error(`no part ${key}`);
  return within(item);
};

beforeEach(() => {
  client = createQueryClient();
  ctx = member("owner");
  storeRows = [
    { id: STORE_A, name: "Maadi", timezone: "Africa/Cairo" },
    { id: STORE_B, name: "Nasr City", timezone: "Africa/Cairo" },
  ];
  confirmTenant.mockReset().mockResolvedValue(true);
  for (const fn of ASKS) fn.mockReset();
  api.entitlements.mockReset();
  entitled(FEATURES);
  api.sales.mockResolvedValue(ok(answerBody()));
  api.shifts.mockResolvedValue(ok(shiftAnswerBody()));
  api.sync.mockResolvedValue(ok(opsAnswerBody()));
  api.stock.mockResolvedValue(ok(stockAnswerBody()));
  api.catalog.mockResolvedValue(ok(catalogAnswerBody()));
  setLocale("en");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("who gets the summary", () => {
  test("staff and a platform admin get nothing, and nothing is read", async () => {
    for (const c of [
      member("store_staff"),
      { ...member("owner"), user: { is_platform_admin: true } },
    ]) {
      ctx = c;
      const { container } = mount();
      await Promise.resolve();
      expect(container.innerHTML).toBe("");
      cleanup();
    }
    expect(api.entitlements).not.toHaveBeenCalled();
  });

  test("nothing without an Ask switched on, and the parts share one availability read", async () => {
    entitled([]);
    const { container } = mount();
    await waitFor(() => expect(api.entitlements).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(container.innerHTML).toBe("");
    cleanup();
    client = createQueryClient();
    api.entitlements.mockClear();
    entitled(FEATURES);
    mount();
    await find();
    expect(api.entitlements).toHaveBeenCalledTimes(1);
  });

  test("a part not switched on, or not for the role, is named and never asked", async () => {
    ctx = member("store_manager");
    entitled(FEATURES.filter((f) => !f.includes("stock")));
    mount();
    await find();
    const left = screen.getByText(t("briefing.leftOut")).parentElement as HTMLElement;
    const names = [...left.querySelectorAll("li")].map((li) => li.textContent);
    expect(names).toEqual([t("briefing.line.sync"), t("briefing.line.stock")]);
    press("briefing.check");
    await screen.findByText(t("briefing.announce.ready"));
    expect(api.sync).not.toHaveBeenCalled();
    expect(api.stock).not.toHaveBeenCalled();
    expect(api.catalog).toHaveBeenCalledTimes(1);
  });
});

describe("what one press sends", () => {
  test("nothing on opening; then one question per part, each with its own key", async () => {
    mount();
    fireEvent.click(await find());
    await Promise.resolve();
    for (const fn of ASKS) expect(fn).not.toHaveBeenCalled();
    press("briefing.check");
    press("briefing.check");
    await screen.findByText(t("briefing.announce.ready"));
    for (const fn of ASKS) expect(fn).toHaveBeenCalledTimes(1);
    expect(new Set(ASKS.map((fn) => fn.mock.calls[0]?.[1])).size).toBe(5);
    // One check of the session before the questions and one after, not one pair per question.
    expect(confirmTenant).toHaveBeenCalledTimes(2);

    const day = lastFullDay(storeRows);
    const locale = "en";
    expect(ASKS.map((fn) => fn.mock.calls[0]?.[0])).toEqual([
      { templateId: "T-01", storeIds: [], from: day, to: day, currency: "EGP", locale },
      { templateId: "T-S3", storeIds: [STORE_A, STORE_B], dateRef: "yesterday", locale },
      { templateId: "OPS-01", storeId: null, period: "current", locale },
      { templateId: "ST-02", storeIds: [], locale },
      { templateId: "C-03", storeIds: [], locale },
    ]);
  });

  test("with a store selected, every part is about that store", async () => {
    ctx = { ...member("owner"), active_store: { id: STORE_B } };
    mount();
    await find();
    press("briefing.check");
    await screen.findByText(t("briefing.announce.ready"));
    for (const fn of [api.sales, api.shifts, api.stock, api.catalog])
      expect(fn.mock.calls[0]?.[0]).toMatchObject({ storeIds: [STORE_B] });
    expect(api.sync.mock.calls[0]?.[0]).toMatchObject({ storeId: STORE_B });
  });

  test("a part that needs one store says so and is not asked", async () => {
    ctx = member("owner", "specific", [STORE_A, STORE_B]);
    storeRows = [...storeRows, { id: "other", name: "Not mine", timezone: "Africa/Cairo" }];
    mount();
    await find();
    press("briefing.check");
    // Not "ready": two parts were not checked.
    await screen.findByText(t("briefing.announce.partial"));
    for (const key of ["briefing.line.sync", "briefing.line.stock"] as const) {
      expect(part(key).getByText(t("briefing.status.notChecked"))).toBeTruthy();
      expect(part(key).getByText(t("briefing.selectStore"))).toBeTruthy();
    }
    expect(api.sync).not.toHaveBeenCalled();
    expect(api.stock).not.toHaveBeenCalled();
    expect(api.sales.mock.calls[0]?.[0]).toMatchObject({ storeIds: [STORE_A, STORE_B] });
  });

  test("the last full day is over in every store", () => {
    const now = new Date("2026-12-24T21:00:00Z"); // 23:00 on the 24th in Cairo, 01:00 on the 25th in Dubai
    const at = (timezone: string) => ({ id: timezone, timezone });
    expect(lastFullDay([at("Asia/Dubai")], now)).toBe("2026-12-24");
    expect(lastFullDay([at("Asia/Dubai"), at("Africa/Cairo")], now)).toBe("2026-12-23");
    // A zone that could not be read is not guessed.
    expect(lastFullDay([at("Asia/Dubai"), { id: "x" }], now)).toBeNull();
    expect(lastFullDay([], now)).toBeNull();
  });

  test("a page left open overnight asks about the day that is over when it is pressed", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T18:00:00Z") }); // 20:00 in Cairo
    mount();
    await find();
    vi.setSystemTime(new Date("2026-12-24T06:00:00Z")); // 08:00 the next morning
    press("briefing.check");
    await screen.findByText(t("briefing.announce.ready"));
    expect(api.sales.mock.calls[0]?.[0]).toMatchObject({ from: "2026-12-23", to: "2026-12-23" });
  });

  test("with the store list unread, sales is not asked and the selected store still is", async () => {
    ctx = { ...member("owner"), active_store: { id: STORE_B } };
    storeRows = [];
    mount();
    await find();
    press("briefing.check");
    await screen.findByText(t("briefing.announce.partial"));
    expect(api.sales).not.toHaveBeenCalled();
    expect(part("briefing.line.sales").getByText(t("briefing.status.couldNotCheck"))).toBeTruthy();
    expect(api.shifts.mock.calls[0]?.[0]).toMatchObject({ storeIds: [STORE_B] });
  });
});

describe("how the answers read", () => {
  test("a part that failed says so, keeps the others, and retries alone", async () => {
    api.sync.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.catalog.mockResolvedValueOnce(ok({ kind: "unavailable", code: "quota_exhausted" }));
    mount();
    await find();
    press("briefing.check");
    await screen.findByText(t("briefing.announce.partial"));
    for (const key of ["briefing.line.sync", "briefing.line.catalog"] as const)
      expect(part(key).getByText(t("briefing.status.couldNotCheck"))).toBeTruthy();
    for (const key of [
      "briefing.line.sales",
      "briefing.line.shifts",
      "briefing.line.stock",
    ] as const)
      expect(part(key).getByText(t("briefing.status.answered"))).toBeTruthy();
    expect(part("briefing.line.stock").getByText("12.5")).toBeTruthy();

    fireEvent.click(
      part("briefing.line.sync").getByRole("button", {
        name: t("aiManagerOps.retry"),
        hidden: true,
      }),
    );
    await waitFor(() =>
      expect(part("briefing.line.sync").getByText(t("briefing.status.answered"))).toBeTruthy(),
    );
    expect(api.sync).toHaveBeenCalledTimes(2);
    expect(api.sync.mock.calls[1]?.[1]).not.toBe(api.sync.mock.calls[0]?.[1]);
    for (const fn of [api.sales, api.shifts, api.stock, api.catalog])
      expect(fn).toHaveBeenCalledTimes(1);
  });

  test("when the session moved to another tenant, no answer is shown", async () => {
    confirmTenant.mockResolvedValueOnce(true).mockResolvedValue(false);
    mount();
    await find();
    press("briefing.check");
    await screen.findByText(t("briefing.announce.none"));
    expect(screen.getAllByText(t("briefing.status.couldNotCheck"))).toHaveLength(5);
    expect(screen.getAllByText(t("briefing.unread"))).toHaveLength(5);
    expect(screen.queryByText("12.5")).toBeNull();
  });

  test("a part that never answers does not hold back the others for good", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.sync.mockReturnValue(held().answer);
    mount();
    await find();
    press("briefing.check");
    await waitFor(() => expect(api.sync).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await screen.findByText(t("briefing.announce.partial"));
    expect(part("briefing.line.sync").getByText(t("briefing.status.couldNotCheck"))).toBeTruthy();
    expect(screen.getAllByText(t("briefing.status.answered"))).toHaveLength(4);
  });

  test("a second retry waits for the first, keeps its focus, and each sends once", async () => {
    api.sync.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.stock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    mount();
    fireEvent.click(await find());
    press("briefing.check");
    await screen.findByText(t("briefing.announce.partial"));
    const slow = held();
    api.sync.mockReturnValueOnce(slow.answer);
    fireEvent.click(part("briefing.line.sync").getByRole("button", { hidden: true }));
    await waitFor(() => expect(api.sync).toHaveBeenCalledTimes(2));
    fireEvent.click(part("briefing.line.stock").getByRole("button", { hidden: true }));
    expect(document.activeElement?.textContent).toBe(t("briefing.line.stock"));
    expect(part("briefing.line.stock").getByText(t("briefing.status.checking"))).toBeTruthy();
    expect(api.stock).toHaveBeenCalledTimes(1);
    slow.arrive(ok(opsAnswerBody()));
    await screen.findByText(t("briefing.announce.ready"));
    expect(api.sync).toHaveBeenCalledTimes(2);
    expect(api.stock).toHaveBeenCalledTimes(2);
  });

  test("another store or tenant drops an answer still on its way, and sends nothing more", async () => {
    for (const change of [
      { active_store: { id: STORE_B } },
      {
        active_tenant: { id: "0190f000-0000-7000-8000-0000000000ff" },
        memberships: [
          {
            tenant_id: "0190f000-0000-7000-8000-0000000000ff",
            store_access_kind: "all" as const,
            accessible_store_ids: [],
          },
        ],
      },
    ]) {
      ctx = member("owner");
      client = createQueryClient();
      api.stock.mockReset();
      const slow = held();
      api.stock.mockReturnValueOnce(slow.answer);
      const { rerender } = mount();
      await find();
      press("briefing.check");
      await waitFor(() => expect(api.stock).toHaveBeenCalledTimes(1));
      ctx = { ...ctx, ...change };
      rerender(tree());
      await find();
      await act(async () => slow.arrive(ok(stockAnswerBody())));
      expect(screen.queryByText("12.5")).toBeNull();
      expect(screen.queryByText(t("briefing.status.answered"))).toBeNull();
      expect(api.stock).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  test("a store chosen at the top drops the old answers", async () => {
    const { rerender } = mount();
    await find();
    press("briefing.check");
    await screen.findByText(t("briefing.announce.ready"));
    ctx = { ...ctx, active_store: { id: STORE_B } };
    rerender(tree());
    expect(screen.queryByText(t("briefing.status.answered"))).toBeNull();
    expect(screen.queryByText("12.5")).toBeNull();
    expect(api.stock).toHaveBeenCalledTimes(1);
  });

  test("a body that cannot be shown stays inside its own part", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    api.stock.mockResolvedValueOnce(ok({ ...stockAnswerBody(), blocks: [null] }));
    mount();
    await find();
    press("briefing.check");
    // It does not count as answered, and it can be asked again on its own.
    await screen.findByText(t("briefing.announce.partial"));
    expect(part("briefing.line.stock").getByText(t("briefing.status.couldNotCheck"))).toBeTruthy();
    expect(part("briefing.line.sales").getByText(t("briefing.status.answered"))).toBeTruthy();
    fireEvent.click(part("briefing.line.stock").getByRole("button", { hidden: true }));
    await screen.findByText(t("briefing.announce.ready"));
    expect(part("briefing.line.stock").getByText("12.5")).toBeTruthy();
    expect(api.sales).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });

  test("each part links to the screen that handles it", async () => {
    mount();
    await find();
    const hrefs = screen.getAllByRole("link", { hidden: true }).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      "/next/sales/day",
      "/shift-closes",
      "/next/books/sync",
      "/next/stock/reorder",
      "/next/products/unmatched",
    ]);
  });
});
