import { setLocale } from "@/i18n/locale";
import { translate } from "@/i18n/translate";
import { createQueryClient } from "@/lib/query";
import { AskAnywhere } from "@/shell/AskAnywhere";
import { useAskAreas } from "@/shell/askAreas";
import type { LineId } from "@/shell/briefing/briefingLines";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { catalogAnswerBody } from "./ai-manager-catalog-fixtures";
import { opsAnswerBody } from "./ai-manager-ops-fixtures";
import { answerBody } from "./ai-manager-sales-fixtures";
import { shiftAnswerBody } from "./ai-manager-shift-fixtures";
import { STORE_A, TENANT_ID, stockAnswerBody } from "./ai-manager-stock-fixtures";

/**
 * RTV-78 the Ask sheet's body: the areas a member has, where it starts, that the same words reach
 * another area once and only by a press, and the next questions. StrictMode runs every effect twice,
 * as in development, so a question asked twice on arrival would show here.
 */
const STORE_B = "0190f000-0000-7000-8000-0000000000b1";
let ctx: Record<string, unknown>;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({ context: ctx, confirmTenant: async () => true }),
}));
let storeRows: Array<{ id: string; name: string; timezone: string }>;
let storesLoading = false;
vi.mock("@/stores/useStoreQueries", async (orig) => ({
  ...(await orig<typeof import("@/stores/useStoreQueries")>()),
  useStoreList: () =>
    storesLoading
      ? { result: undefined, isLoading: true }
      : { result: { kind: "rows", rows: storeRows }, isLoading: false },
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

type Key = Parameters<typeof translate>[1];
const t = (key: Key, params?: Record<string, string>) => translate("en", key, params);
const ok = (data: unknown) => ({ status: 200, data });
const unread = ok({ kind: "refusal", code: "unsupported_question", locale: "en" });
const entitled = (features: readonly string[]) =>
  api.entitlements.mockResolvedValue(
    ok({ features: features.map((featureId) => ({ featureId, availability: "available" })) }),
  );
const member = (role: string, over: Record<string, unknown> = {}) => ({
  user: { id: "u1" },
  active_tenant: { id: TENANT_ID },
  active_store: null,
  active_role_code: role,
  memberships: [{ tenant_id: TENANT_ID, store_access_kind: "all", accessible_store_ids: [] }],
  ...over,
});

function Sheet({ workspace }: Readonly<{ workspace: string }>) {
  const areas = useAskAreas();
  return areas.length > 0 ? <AskAnywhere areas={areas} workspace={workspace} /> : null;
}
let client = createQueryClient();
const tree = (workspace: string) => (
  <StrictMode>
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Sheet workspace={workspace} />
      </MemoryRouter>
    </QueryClientProvider>
  </StrictMode>
);
const mount = (workspace = "today") => render(tree(workspace));
const areaGroup = () => screen.findByRole("group", { name: t("askAnywhere.areas") });
const chosen = async () =>
  within(await areaGroup())
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent);
const button = (name: string) => screen.getByRole("button", { name });
/** The question is the last text box of every panel (sales has the currency before it). */
const questionBox = () => screen.getAllByRole("textbox").at(-1) as HTMLInputElement;
const type = (value: string) => fireEvent.change(questionBox(), { target: { value } });
const askIn = (key: Key) => t("askAnywhere.askIn", { area: t(key) });
const askNext = (key: Key) => t("askAnywhere.nextAsk", { question: t(key) });
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

beforeEach(() => {
  client = createQueryClient();
  storesLoading = false;
  ctx = member("owner");
  storeRows = [
    { id: STORE_A, name: "Maadi", timezone: "Africa/Cairo" },
    { id: STORE_B, name: "Nasr City", timezone: "Africa/Cairo" },
  ];
  for (const fn of [...ASKS, api.entitlements]) fn.mockReset();
  entitled(FEATURES);
  api.sales.mockResolvedValue(ok(answerBody()));
  api.shifts.mockResolvedValue(ok(shiftAnswerBody()));
  api.sync.mockResolvedValue(ok(opsAnswerBody()));
  api.stock.mockResolvedValue(ok(stockAnswerBody()));
  api.catalog.mockResolvedValue(ok(catalogAnswerBody()));
  setLocale("en");
});
afterEach(cleanup);

describe("the areas", () => {
  test("a role without an Ask reads nothing and gets nothing", async () => {
    for (const c of [
      member("store_staff"),
      member("owner", { user: { id: "u1", is_platform_admin: true } }),
    ]) {
      ctx = c;
      const { container } = mount();
      await settle();
      expect(container.innerHTML).toBe("");
      cleanup();
    }
    expect(api.entitlements).not.toHaveBeenCalled();
  });

  test("an owner has the five; a store manager never sees sync; opening sends no question", async () => {
    mount();
    const names = async () =>
      within(await areaGroup())
        .getAllByRole("button")
        .map((b) => b.textContent);
    const line = (id: string) => t(`briefing.line.${id}` as Key);
    expect(await names()).toEqual(["sales", "shifts", "sync", "stock", "catalog"].map(line));
    expect(api.entitlements).toHaveBeenCalledTimes(1);
    cleanup();
    client = createQueryClient();
    ctx = member("store_manager");
    mount();
    expect(await names()).toEqual(["sales", "shifts", "stock", "catalog"].map(line));
    await settle();
    for (const fn of ASKS) expect(fn).not.toHaveBeenCalled();
  });

  test.each([
    ["today", "sales", "sales"],
    ["stock", "stock", "stock"],
    ["products", "catalog", "catalog"],
    ["books", "sync", "sync"],
    ["network", "sales", "sales"],
  ])("on %s it starts on %s", async (workspace, area) => {
    mount(workspace);
    expect(await chosen()).toEqual([t(`briefing.line.${area}` as Key)]);
  });

  test("the screen's own area is not available: the first available one; one area shows no choice", async () => {
    entitled(["ai.manager_shift.ask_explain", "ai.manager_catalog.ask_explain"]);
    mount("stock");
    expect(await chosen()).toEqual([t("briefing.line.shifts")]);
    cleanup();
    client = createQueryClient();
    entitled(["ai.manager_stock.ask_explain"]);
    mount("sales");
    await screen.findByRole("heading", { name: t("aiManagerStock.title") });
    expect(screen.queryByRole("group", { name: t("askAnywhere.areas") })).toBeNull();
  });
});

describe("the same words in another area", () => {
  test("an unread typed question offers the areas not tried; each press asks once, there", async () => {
    api.stock.mockResolvedValue(unread);
    api.catalog.mockResolvedValue(unread);
    mount("stock");
    await areaGroup();
    type("  ترحيل الفواتير  ");
    fireEvent.click(button(t("aiManagerStock.ask")));
    await screen.findByRole("heading", { name: t("askAnywhere.elsewhere") });
    expect(screen.queryByRole("button", { name: askIn("briefing.line.stock") })).toBeNull();

    fireEvent.click(button(askIn("briefing.line.catalog")));
    await waitFor(() => expect(api.catalog).toHaveBeenCalledTimes(1));
    expect(await chosen()).toEqual([t("briefing.line.catalog")]);
    await screen.findByRole("heading", { name: t("askAnywhere.elsewhere") });
    expect(screen.queryByRole("button", { name: askIn("briefing.line.stock") })).toBeNull();
    expect(screen.queryByRole("button", { name: askIn("briefing.line.catalog") })).toBeNull();

    fireEvent.click(button(askIn("briefing.line.sync")));
    await waitFor(() => expect(api.sync).toHaveBeenCalledTimes(1));
    await settle();
    for (const fn of [api.stock, api.catalog, api.sync]) {
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn.mock.calls[0]?.[0].question).toBe("ترحيل الفواتير");
    }
    expect(document.activeElement).toBe(button(t("aiManagerOps.ask")));
    expect(screen.queryByRole("heading", { name: t("askAnywhere.elsewhere") })).toBeNull();
  });

  test("an area that needs a store first keeps the words and sends nothing", async () => {
    api.stock.mockResolvedValue(unread);
    ctx = member("owner", {
      memberships: [
        {
          tenant_id: TENANT_ID,
          store_access_kind: "specific",
          accessible_store_ids: [STORE_A, STORE_B],
        },
      ],
    });
    mount("sales");
    api.sales.mockResolvedValue(unread);
    await areaGroup();
    type("forced closes");
    fireEvent.click(button(t("aiManagerSales.ask")));
    fireEvent.click(await screen.findByRole("button", { name: askIn("briefing.line.shifts") }));
    await screen.findByText(t("aiManagerShift.error.noStore"));
    expect(questionBox().value).toBe("forced closes");
    expect(api.shifts).not.toHaveBeenCalled();
  });

  test("the pressed area goes away before it opens: the words are asked nowhere", async () => {
    api.catalog.mockResolvedValue(unread);
    const sheet = (areas: readonly LineId[]) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AskAnywhere areas={areas} workspace="products" />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(sheet(["sales", "catalog"]));
    type("forced closes");
    fireEvent.click(button(t("aiManagerCatalog.ask")));
    const elsewhere = await screen.findByRole("button", { name: askIn("briefing.line.sales") });
    storesLoading = true;
    fireEvent.click(elsewhere);
    rerender(sheet(["catalog"]));
    await settle();
    expect(questionBox().value).toBe("");
    expect(api.catalog).toHaveBeenCalledTimes(1);
    expect(api.sales).not.toHaveBeenCalled();
  });

  test("picking an area by hand carries nothing; a chip's refusal offers nothing", async () => {
    api.stock.mockResolvedValue(unread);
    mount("stock");
    fireEvent.click(await screen.findByRole("button", { name: t("aiManagerStock.chip.ST02") }));
    fireEvent.click(button(t("aiManagerStock.ask")));
    await screen.findByText(t("aiManagerStock.refusal.unsupported"));
    expect(screen.queryByRole("heading", { name: t("askAnywhere.elsewhere") })).toBeNull();
    fireEvent.click(button(t("briefing.line.sales")));
    await settle();
    expect(questionBox().value).toBe("");
    expect(api.sales).not.toHaveBeenCalled();
  });

  test("a changed store drops the answer and the words", async () => {
    api.stock.mockResolvedValue(unread);
    const { rerender } = mount("stock");
    await areaGroup();
    type("something");
    fireEvent.click(button(t("aiManagerStock.ask")));
    await screen.findByRole("heading", { name: t("askAnywhere.elsewhere") });
    ctx = member("owner", { active_store: { id: STORE_B } });
    rerender(tree("stock"));
    expect(screen.queryByRole("heading", { name: t("askAnywhere.elsewhere") })).toBeNull();
    expect(questionBox().value).toBe("");
    await settle();
    expect(api.stock).toHaveBeenCalledTimes(1);
  });
});

describe("the next question", () => {
  test("one press asks it with the same stores and dates, and focus moves to Ask", async () => {
    mount("sales");
    fireEvent.click(await screen.findByRole("button", { name: t("aiManagerSales.chip.T01") }));
    fireEvent.change(screen.getByLabelText(t("sales.filter.from")), {
      target: { value: "2026-12-01" },
    });
    fireEvent.change(screen.getByLabelText(t("sales.filter.to")), {
      target: { value: "2026-12-05" },
    });
    api.sales.mockResolvedValue(ok({ ...answerBody(), templateId: "T-01" }));
    fireEvent.click(button(t("aiManagerSales.ask")));
    const next = await screen.findByRole("region", { name: t("askAnywhere.next") });
    expect(within(next).getAllByRole("button").length).toBeLessThanOrEqual(3);
    fireEvent.click(button(askNext("aiManagerSales.chip.T02")));
    await waitFor(() => expect(api.sales).toHaveBeenCalledTimes(2));
    await settle();
    expect(api.sales).toHaveBeenCalledTimes(2);
    const [first, second] = api.sales.mock.calls;
    expect(second?.[0]).toEqual({ ...first?.[0], templateId: "T-02" });
    expect(second?.[1]).not.toBe(first?.[1]);
    expect(document.activeElement).toBe(button(t("aiManagerSales.ask")));
  });
});
