import { CatalogAskMount } from "@/catalog-ask/CatalogAskMount";
import {
  type CatalogPage,
  catalogChipsFor,
  catalogStoresOf,
  safeLinks,
  validateCatalogAsk,
} from "@/catalog-ask/catalogAskLogic";
import { setLocale } from "@/i18n/locale";
import { translate } from "@/i18n/translate";
import { createQueryClient } from "@/lib/query";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  BATCH_ID,
  STORE_A,
  TENANT_ID,
  catalogAnswerBody,
  catalogRefusalBody,
} from "./ai-manager-catalog-fixtures";

/**
 * RTV-56 catalog Ask panel: role and availability gating, the request per page and scope, the period
 * of the new-barcodes question, links limited to the named Console screens, and how an answer reads
 * (Unknown never zero, untrusted text fenced, store by name).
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
vi.mock("@/lib/ai-manager-catalog-queries", () => ({
  consoleExplainCatalogQuality: (...a: unknown[]) => explain(...a),
}));
const entitlements = vi.fn();
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: (...a: unknown[]) => entitlements(...a),
}));

const t = (key: Parameters<typeof translate>[1]) => translate("en", key);
const ok = (data: unknown) => ({ status: 200, data });
const PRODUCTS: CatalogPage = { kind: "products" };
const IMPORT: CatalogPage = { kind: "import", batchId: BATCH_ID };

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
function mount(page: CatalogPage, enabled: boolean | null = true) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <CatalogAskMount page={page} useStoreNames={NAMES} enabled={enabled ?? undefined} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function ask(chip: string) {
  fireEvent.click(await screen.findByRole("button", { name: chip }));
  press(t("aiManagerCatalog.ask"));
}

beforeEach(() => {
  ctx = role("owner");
  explain.mockReset();
  entitlements.mockReset();
  setLocale("en");
});
afterEach(() => cleanup());

describe("who gets the panel", () => {
  test("staff, platform admins and a store manager on an import get nothing, and nothing is read", async () => {
    const cases: Array<[Ctx, CatalogPage]> = [
      [role("store_staff"), PRODUCTS],
      [{ ...role("owner"), user: { is_platform_admin: true } }, PRODUCTS],
      [role("store_manager"), IMPORT],
    ];
    for (const [c, page] of cases) {
      ctx = c;
      const { container } = mount(page, null);
      await Promise.resolve();
      expect(container.innerHTML).toBe("");
      cleanup();
    }
    expect(entitlements).not.toHaveBeenCalled();
  });

  test("hidden until the server says the catalog feature is available", async () => {
    entitlements.mockResolvedValue(
      ok({ view: "minimal", evaluatedAt: "2026-12-23T08:00:00Z", features: [] }),
    );
    const { container } = mount(PRODUCTS, null);
    await waitFor(() => expect(entitlements).toHaveBeenCalledWith(TENANT_ID));
    expect(container.innerHTML).toBe("");
    expect(explain).not.toHaveBeenCalled();
    cleanup();
    entitlements.mockResolvedValue(
      ok({
        view: "minimal",
        evaluatedAt: "2026-12-23T08:00:00Z",
        features: [{ featureId: "ai.manager_catalog.ask_explain", availability: "available" }],
      }),
    );
    mount(PRODUCTS, null);
    expect(await screen.findByRole("heading", { name: t("aiManagerCatalog.title") })).toBeTruthy();
  });

  test("the panel is in Arabic when the locale is Arabic", () => {
    setLocale("ar");
    mount(PRODUCTS);
    expect(
      screen.getByRole("heading", { name: translate("ar", "aiManagerCatalog.title") }),
    ).toBeTruthy();
  });
});

describe("the request", () => {
  test("all stores with tenant-wide access, a fresh key per submit, the answer as read", async () => {
    explain.mockResolvedValue(ok(catalogAnswerBody()));
    mount(PRODUCTS);
    await ask(t("aiManagerCatalog.chip.C04"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0]).toEqual({ templateId: "C-04", storeIds: [], locale: "en" });

    const table = await screen.findByRole("table");
    expect(within(table).getByText("Nasr City")).toBeTruthy();
    const code = within(table).getByText("62210001");
    expect(code.tagName).toBe("BDI");
    expect(code.closest("a")).toBeNull();
    expect(within(table).getByText(t("aiManagerCatalog.figure.unknown"))).toBeTruthy();
    expect(within(table).queryByText("0")).toBeNull();
    const links = screen.getByRole("list", { name: t("aiManagerCatalog.links.label") });
    expect(within(links).getAllByRole("link")).toHaveLength(1);
    expect(within(links).getByRole("link").getAttribute("href")).toBe("/unknown-items");

    press(t("aiManagerCatalog.ask"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(2));
    expect(explain.mock.calls[1][1]).not.toBe(explain.mock.calls[0][1]);
  });

  test("a store-limited manager sends the grant and is offered no tenant-wide question", async () => {
    ctx = role("store_manager", "specific", [STORE_A]);
    explain.mockResolvedValue(ok(catalogAnswerBody()));
    mount(PRODUCTS);
    expect(screen.queryByRole("button", { name: t("aiManagerCatalog.chip.C06") })).toBeNull();
    await ask(t("aiManagerCatalog.chip.C03"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0].storeIds).toEqual([STORE_A]);
  });

  test("no known store: nothing is sent", async () => {
    ctx = role("tenant_admin", "specific", []);
    mount(PRODUCTS);
    await ask(t("aiManagerCatalog.chip.C03"));
    expect(await screen.findByText(t("aiManagerCatalog.error.noStore"))).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();
  });

  test("new barcodes needs both days; then they are sent", async () => {
    explain.mockResolvedValue(ok(catalogAnswerBody({ templateId: "C-05" })));
    mount(PRODUCTS);
    await ask(t("aiManagerCatalog.chip.C05"));
    expect(await screen.findByText(t("aiManagerCatalog.error.periodNeeded"))).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(t("aiManagerCatalog.period.from")), {
      target: { value: "2026-12-01" },
    });
    fireEvent.change(screen.getByLabelText(t("aiManagerCatalog.period.to")), {
      target: { value: "2026-12-07" },
    });
    press(t("aiManagerCatalog.ask"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0]).toMatchObject({ from: "2026-12-01", to: "2026-12-07" });
  });

  test("an import page sends its batch; a write request is refused with the screen to use", async () => {
    explain.mockResolvedValue(ok(catalogRefusalBody("catalog_write_not_supported")));
    mount(IMPORT);
    await ask(t("aiManagerCatalog.chip.C01"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0]).toEqual({
      templateId: "C-01",
      batchId: BATCH_ID,
      storeIds: [],
      locale: "en",
    });
    expect(await screen.findByText(t("aiManagerCatalog.refusal.write"))).toBeTruthy();
    expect(
      screen.getByRole("link", { name: t("aiManagerCatalog.link.reconBacklog") }),
    ).toBeTruthy();
  });
});

describe("rules", () => {
  test("chips per page and role", () => {
    expect(catalogChipsFor(PRODUCTS, "owner").map((c) => c.id)).toEqual([
      "C-03",
      "C-04",
      "C-05",
      "C-06",
      "C-07",
      "C-08",
      "C-09",
    ]);
    expect(catalogChipsFor(IMPORT, "tenant_admin").map((c) => c.id)).toEqual([
      "C-01",
      "C-02",
      "C-08",
      "C-09",
    ]);
    expect(catalogChipsFor(IMPORT, "store_manager")).toEqual([]);
  });

  test("the active store wins; an unknown grant sends nothing", () => {
    const scope = { activeStoreId: STORE_A, tenantWide: true, grant: [] };
    expect(catalogStoresOf(scope)).toEqual([STORE_A]);
    expect(catalogStoresOf({ ...scope, activeStoreId: null, tenantWide: false })).toBeUndefined();
  });

  test("a period longer than 31 days is refused", () => {
    const scope = { activeStoreId: null, tenantWide: true, grant: [] };
    const choice = { kind: "template" as const, templateId: "C-05" as const };
    const period = { from: "2026-11-01", to: "2026-12-02" };
    expect(validateCatalogAsk(PRODUCTS, choice, scope, period).period).toBe(
      "aiManagerCatalog.error.periodRange",
    );
  });

  test("only the named Console screens may be linked", () => {
    const link = (route: string) => ({ route, labelKey: "mcx.link.import_errors" });
    const good = `/catalog/import/${BATCH_ID}/validate?status=error`;
    const routes = [good, "//evil.example", "/catalog/import/x/publish", "/users"];
    expect(safeLinks(routes.map(link)).map((l) => l.route)).toEqual([good]);
    expect(safeLinks([{ route: "/unknown-items", labelKey: "mcx.link.other" }])).toEqual([]);
  });
});
