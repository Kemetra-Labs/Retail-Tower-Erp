import { setLocale } from "@/i18n";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-165 the Categories view of the Products workspace, in English and Arabic: the list, add,
 * rename and retire in the side sheet, a retire refused while the category is used, and who is
 * offered the actions (owner and tenant admin with access to every store).
 */

const C1 = "0190f000-0000-7000-8000-0000000000d1";
const C2 = "0190f000-0000-7000-8000-0000000000d2";
const T1 = "2026-12-01T10:00:00.000Z";

let role = "owner";
let storeAccess = "all";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: storeAccess }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const categoriesRead = vi.fn();
const createWrite = vi.fn();
const renameWrite = vi.fn();
const retireWrite = vi.fn();
vi.mock("@/lib/category-queries", () => ({
  consoleCreateCatalogCategory: (...a: unknown[]) => createWrite(...a),
  consoleRenameCatalogCategory: (...a: unknown[]) => renameWrite(...a),
  consoleRetireCatalogCategory: (...a: unknown[]) => retireWrite(...a),
}));
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogCategories: (...a: unknown[]) => categoriesRead(...a),
}));

const category = (categoryId: string, name: string) => ({
  categoryId,
  name,
  description: null,
  updatedAt: T1,
});
const ok = (data: unknown, status = 200) => ({ status, data, error: undefined });
const fail = (status: number, code?: string) => ({
  status,
  data: undefined,
  error: { error: { code, message: "x", request_id: "req-7" } },
});
const list = (...items: unknown[]) => ok({ items });

function adapter(): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(["/catalog/products", "/catalog/import"]),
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

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{`${loc.pathname}${loc.search}`}</output>;
}

function mount(path = "/next/products/categories") {
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <Where />
          </>
        ),
        children: [
          { path: "/next/products/:view?/:item?", element: <ProductsPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

const where = () => screen.getByTestId("where").textContent ?? "";
const sheet = () => screen.getByRole("dialog");
const nameField = () => within(sheet()).getByRole("textbox");
const type = (value: string) => fireEvent.change(nameField(), { target: { value } });
const press = (name: string) => fireEvent.click(within(sheet()).getByRole("button", { name }));
const open = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  storeAccess = "all";
  categoriesRead.mockReset();
  categoriesRead.mockResolvedValue(list(category(C1, "Dairy"), category(C2, "Drinks")));
  createWrite.mockReset();
  renameWrite.mockReset();
  retireWrite.mockReset();
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

const WORDS = {
  en: {
    tab: "Categories",
    add: "Add category",
    rename: "Rename the category Drinks",
    retire: "Retire the category Drinks",
    saveName: "Save name",
    confirmRetire: "Retire category",
    added: "Category added",
    renamed: "Category renamed",
    retired: "Category retired",
    taken: "A category with this name already exists.",
    inUse: /Products or offers still use this category/,
    showProducts: "Show its products",
  },
  ar: {
    tab: "الفئات",
    add: "إضافة فئة",
    rename: "تغيير اسم الفئة Drinks",
    retire: "إيقاف الفئة Drinks",
    saveName: "حفظ الاسم",
    confirmRetire: "إيقاف الفئة",
    added: "أُضيفت الفئة",
    renamed: "تغيّر اسم الفئة",
    retired: "أُوقفت الفئة",
    taken: "توجد فئة بهذا الاسم بالفعل.",
    inUse: /ما زالت أصناف أو عروض تستخدم هذه الفئة/,
    showProducts: "عرض أصنافها",
  },
} as const;

describe.each(["en", "ar"] as const)("categories in %s", (locale) => {
  const w = WORDS[locale];
  const submit = () => press(locale === "en" ? "Add category" : "إضافة الفئة");
  beforeEach(() => setLocale(locale));

  test("the tab is current and the list offers add, rename and retire", async () => {
    mount();
    await screen.findByRole("link", { name: "Dairy" });
    expect(screen.getByRole("link", { name: w.tab }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: w.add })).toBeTruthy();
    expect(screen.getByRole("button", { name: w.rename })).toBeTruthy();
    expect(screen.getByRole("button", { name: w.retire })).toBeTruthy();
    expect(categoriesRead).toHaveBeenCalledTimes(1);
  });

  test("add: a throttled retry keeps the key of the create that may have landed", async () => {
    createWrite
      .mockResolvedValueOnce(fail(500, "internal_error"))
      .mockResolvedValueOnce(fail(429, "rate_limited"))
      .mockResolvedValue(ok(category(C2, "Bakery"), 201));
    mount();
    await open(w.add);
    type("Bakery");
    const button = () =>
      within(sheet()).getByRole("button", {
        name: locale === "en" ? "Add category" : "إضافة الفئة",
      });
    for (let call = 1; call <= 2; call += 1) {
      submit();
      await waitFor(() => expect(createWrite).toHaveBeenCalledTimes(call));
      await waitFor(() => expect(button()).toHaveProperty("disabled", false));
    }
    submit();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const keys = createWrite.mock.calls.map((c) => c[1]);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  test("add: one keyed POST with the trimmed name, then the list is read again", async () => {
    createWrite.mockResolvedValue(ok(category(C2, "Bakery"), 201));
    mount();
    await open(w.add);
    type("  Bakery ");
    submit();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(createWrite.mock.calls[0][0]).toBe("Bakery");
    expect(createWrite.mock.calls[0][1]).toBeTruthy();
    expect(screen.getByText(w.added)).toBeTruthy();
    await waitFor(() => expect(categoriesRead).toHaveBeenCalledTimes(2));
  });

  test("a taken name is an error on the field", async () => {
    createWrite.mockResolvedValue(fail(409, "category_name_conflict"));
    mount();
    await open(w.add);
    type("Dairy");
    submit();
    expect(await within(sheet()).findByText(w.taken)).toBeTruthy();
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
  });

  test("rename sends the name and the updatedAt as read", async () => {
    renameWrite.mockResolvedValue(ok(category(C2, "Juices")));
    mount();
    await open(w.rename);
    type("Juices");
    press(w.saveName);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(renameWrite.mock.calls[0]).toEqual([C2, "Juices", T1]);
    expect(screen.getByText(w.renamed)).toBeTruthy();
  });

  test("retire asks first, then sends the updatedAt as read", async () => {
    retireWrite.mockResolvedValue(ok(category(C2, "Drinks")));
    mount();
    await open(w.retire);
    expect(retireWrite).not.toHaveBeenCalled();
    categoriesRead.mockResolvedValue(list(category(C1, "Dairy")));
    press(w.confirmRetire);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(retireWrite.mock.calls[0]).toEqual([C2, T1]);
    expect(screen.getByText(w.retired)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("link", { name: "Drinks" })).toBeNull());
  });

  test("a used category is refused: the sheet says why and links to its products", async () => {
    retireWrite.mockResolvedValue(fail(409, "category_in_use"));
    mount();
    await open(w.retire);
    press(w.confirmRetire);
    expect(await within(sheet()).findByText(w.inUse)).toBeTruthy();
    expect(within(sheet()).getByRole("link", { name: w.showProducts }).getAttribute("href")).toBe(
      `/next/products?category=${C2}&status=any`,
    );
    expect(within(sheet()).getByRole("button", { name: w.confirmRetire })).toHaveProperty(
      "disabled",
      true,
    );
  });
});

describe("who manages categories", () => {
  test.each([
    ["store_manager", "all"],
    ["owner", "specific"],
    ["tenant_admin", "specific"],
  ])("%s with %s store access reads the list but is offered no action", async (r, access) => {
    role = r;
    storeAccess = access;
    mount("/next/products/categories?panel=category-new");
    await screen.findByRole("link", { name: "Dairy" });
    expect(screen.queryByRole("button", { name: /Add category|Rename|Retire/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(where()).toContain("/next/products/categories");
  });
});
