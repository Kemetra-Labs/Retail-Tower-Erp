import { setLocale } from "@/i18n/locale";
import { translate } from "@/i18n/translate";
import { createQueryClient } from "@/lib/query";
import { StockAskMount } from "@/stock-ask/StockAskMount";
import {
  STOCK_COLUMN_COPY,
  STOCK_STATEMENT_COPY,
  type StockAskPage,
  classifyStock,
  stockMissingKey,
  stockStateKey,
  stockStoresOf,
  validateStockAsk,
} from "@/stock-ask/stockAskLogic";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PRODUCT_ID, STORE_A, TENANT_ID, stockAnswerBody } from "./ai-manager-stock-fixtures";

/**
 * RTV-64 stock Ask panel: role and availability gating, the request per page and scope, and how an
 * answer reads (an unreliable figure never a number, a missing one never zero, untrusted text plain).
 */
interface Ctx {
  user?: { is_platform_admin?: boolean };
  active_tenant?: { id: string } | null;
  active_store?: { id: string } | null;
  active_role_code?: string | null;
  memberships?: Array<{
    tenant_id: string;
    store_access_kind?: "all" | "specific";
    accessible_store_ids?: string[];
  }>;
}
let ctx: Ctx = {};
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: { ...ctx, user: { id: "u1", ...ctx.user } },
    confirmTenant: async () => true,
  }),
}));
const explain = vi.fn();
vi.mock("@/lib/ai-manager-stock-queries", () => ({
  consoleExplainStock: (...a: unknown[]) => explain(...a),
}));
const entitlements = vi.fn();
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: (...a: unknown[]) => entitlements(...a),
}));

const STORE_B = "0190f000-0000-7000-8000-0000000000b1";
const t = (key: Parameters<typeof translate>[1]) => translate("en", key);
const ok = (data: unknown) => ({ status: 200, data });
const LIST: StockAskPage = { storeId: null, productId: null };
const PRODUCT: StockAskPage = { storeId: STORE_A, productId: PRODUCT_ID };

function role(code: string, kind: "all" | "specific" = "all", grant: string[] = []): Ctx {
  return {
    active_tenant: { id: TENANT_ID },
    active_store: null,
    active_role_code: code,
    memberships: [{ tenant_id: TENANT_ID, store_access_kind: kind, accessible_store_ids: grant }],
  };
}

const NAMES = () => new Map([[STORE_A, "Nasr City"]]);

/** `null`: no override, so the mount asks the server whether the feature is available. */
function mount(page: StockAskPage, enabled: boolean | null = true) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <StockAskMount page={page} useStoreNames={NAMES} enabled={enabled ?? undefined} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name, hidden: true }));
async function ask(chip: string) {
  fireEvent.click(await screen.findByRole("button", { name: chip, hidden: true }));
  press(t("aiManagerStock.ask"));
}

beforeEach(() => {
  ctx = role("owner");
  explain.mockReset();
  entitlements.mockReset();
  setLocale("en");
});
afterEach(() => cleanup());

describe("who gets the panel", () => {
  test("staff and platform admins get nothing, and nothing is read", async () => {
    for (const c of [
      role("store_staff"),
      { ...role("owner"), user: { is_platform_admin: true } },
    ] satisfies Ctx[]) {
      ctx = c;
      const { container } = mount(LIST, null);
      await Promise.resolve();
      expect(container.innerHTML).toBe("");
      cleanup();
    }
    expect(entitlements).not.toHaveBeenCalled();
  });

  test("hidden until the server says the stock feature is available", async () => {
    const view = { view: "minimal", evaluatedAt: "2026-12-23T08:00:00Z" };
    entitlements.mockResolvedValue(ok({ ...view, features: [] }));
    const { container } = mount(LIST, null);
    await waitFor(() => expect(entitlements).toHaveBeenCalledWith(TENANT_ID));
    expect(container.innerHTML).toBe("");
    cleanup();
    const features = [{ featureId: "ai.manager_stock.ask_explain", availability: "available" }];
    entitlements.mockResolvedValue(ok({ ...view, features }));
    mount(LIST, null);
    expect(
      await screen.findByText(t("aiManagerStock.title"), { selector: "summary" }),
    ).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();
  });
});

describe("the request", () => {
  test("a list page of a tenant-wide caller asks for every store", async () => {
    explain.mockResolvedValue(ok(stockAnswerBody()));
    mount(LIST);
    expect(
      screen.queryByRole("button", { name: t("aiManagerStock.chip.ST01"), hidden: true }),
    ).toBeNull();
    await ask(t("aiManagerStock.chip.ST02"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0]?.[0]).toEqual({ templateId: "ST-02", storeIds: [], locale: "en" });
  });

  test("a product page sends its product and its store, over the selected store", async () => {
    ctx = { ...role("owner"), active_store: { id: STORE_B } };
    explain.mockResolvedValue(ok(stockAnswerBody()));
    mount(PRODUCT);
    await ask(t("aiManagerStock.chip.ST01"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0]?.[0]).toEqual({
      templateId: "ST-01",
      productId: PRODUCT_ID,
      storeIds: [STORE_A],
      locale: "en",
    });
  });

  test("several stores and none selected: the person is told, and nothing is sent", async () => {
    ctx = role("store_manager", "specific", [STORE_A, STORE_B]);
    mount(LIST);
    await ask(t("aiManagerStock.chip.ST02"));
    expect(await screen.findByText(t("aiManagerStock.error.selectStore"))).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();
  });
});

describe("the answer", () => {
  test("figures as read, no days for an unreliable one, untrusted text plain, store by name", async () => {
    explain.mockResolvedValue(ok(stockAnswerBody()));
    mount(LIST);
    await ask(t("aiManagerStock.chip.ST02"));
    const [reorder, untrusted] = await screen.findAllByRole("table", { hidden: true });
    if (!reorder || !untrusted) throw new Error("two tables expected");
    expect(screen.getByText(t("aiManagerStock.st.toReorder"))).toBeTruthy();
    expect(within(reorder).getByText("Nasr City")).toBeTruthy();
    const name = within(reorder).getByText("Panadol Extra");
    expect(name.tagName).toBe("BDI");
    expect(name.closest("a")).toBeNull();
    for (const figure of ["12.5", "3", "40"])
      expect(within(reorder).getByText(figure)).toBeTruthy();

    expect(screen.getByText(t("aiManagerStock.st.cannotSay"))).toBeTruthy();
    expect(within(untrusted).getByText(t("stockWhy.notReliable"))).toBeTruthy();
    expect(within(untrusted).getByText(t("stockWhy.reason.neverCounted"))).toBeTruthy();
    expect(within(untrusted).getByText(t("stockWhy.lastCounted.never"))).toBeTruthy();
    expect(within(untrusted).getByText(t("aiManagerStock.figure.unknown"))).toBeTruthy();
    expect(within(untrusted).queryByText("0")).toBeNull();
    for (const key of [
      "aiManagerStock.notice.truncated",
      "aiManagerStock.decline.partial",
      "aiManagerStock.gap.terminals",
      "aiManagerStock.source.partial",
    ] as const)
      expect(screen.getByText(t(key), { exact: false })).toBeTruthy();
    // The source line shows its own time, not the copy's placeholder.
    expect(document.querySelector(".ams-sources time")?.getAttribute("datetime")).toBe(
      "2026-12-23T08:00:00Z",
    );
    expect(document.body.textContent).not.toMatch(/\{\w+\}/);
  });

  test("a typed request to order is refused in words", async () => {
    explain.mockResolvedValue(
      ok({ kind: "refusal", family: "answer", code: "write_action_not_supported" }),
    );
    mount(LIST);
    fireEvent.change(screen.getByLabelText(t("aiManagerStock.question.label")), {
      target: { value: "اطلب النواقص" },
    });
    press(t("aiManagerStock.ask"));
    expect(await screen.findByText(t("aiManagerStock.refusal.write"))).toBeTruthy();
    expect(explain.mock.calls[0]?.[0]).toEqual({
      question: "اطلب النواقص",
      storeIds: [],
      locale: "en",
    });
  });

  test("a store or product out of reach reads as not available", () => {
    expect(classifyStock({ status: 404, error: { error: { code: "not_found" } } }).kind).toBe(
      "denied",
    );
  });
});

describe("rules", () => {
  test("the page's store wins, then the only store, then the selected one", () => {
    const scope = { onlyStoreId: null, activeStoreId: STORE_B, tenantWide: true, grant: [] };
    expect(stockStoresOf(PRODUCT, scope)).toEqual([STORE_A]);
    expect(stockStoresOf(LIST, scope)).toEqual([STORE_B]);
    expect(stockStoresOf(LIST, { ...scope, onlyStoreId: STORE_A })).toEqual([STORE_A]);
    expect(stockStoresOf(LIST, { ...scope, activeStoreId: null })).toEqual([]);
    const limited = { ...scope, activeStoreId: null, tenantWide: false };
    expect(stockStoresOf(LIST, { ...limited, grant: [STORE_A] })).toEqual([STORE_A]);
    expect(stockStoresOf(LIST, limited)).toBeUndefined();
  });

  test("a question is needed, of at most 500 characters", () => {
    const typed = (question: string) => validateStockAsk({ kind: "question", question }, []).choice;
    expect(validateStockAsk(null, []).choice).toBe("aiManagerStock.error.noChoice");
    expect(typed("  ")).toBe("aiManagerStock.error.noChoice");
    expect(typed("x".repeat(501))).toBe("aiManagerStock.error.questionTooLong");
    expect(typed("x".repeat(500))).toBeUndefined();
  });

  test("an unknown state or a missing value is never good news", () => {
    expect(stockStateKey("trust_state.trusted")).toBe("aiManagerStock.state.trusted");
    expect(stockStateKey("unknown_state")).toBe("aiManagerStock.state.unknown");
    expect(stockStateKey("trust_reason.new_one")).toBe("stockWhy.reason.other");
    expect(stockMissingKey("days_left", ["reason"])).toBe("stockWhy.notReliable");
    expect(stockMissingKey("days_left")).toBe("aiManagerStock.figure.unknown");
  });

  test("every statement and column has copy in both languages", () => {
    for (const key of [...Object.values(STOCK_STATEMENT_COPY), ...Object.values(STOCK_COLUMN_COPY)])
      for (const locale of ["ar", "en"] as const) expect(translate(locale, key)).not.toBe(key);
  });
});
