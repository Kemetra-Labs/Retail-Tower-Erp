import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1743 (S5) the Brands view of the VNext Products workspace: the whole list with a local search,
 * a brand's products through the Catalog filter, and create (keyed) and rename (expectedUpdatedAt)
 * in the workspace's side sheet, for owner and tenant admin. Data router, so Back is real.
 */

const B1 = "0190f000-0000-7000-8000-0000000000c1";
const B2 = "0190f000-0000-7000-8000-0000000000c2";
const B3 = "0190f000-0000-7000-8000-0000000000c3";
const T1 = "2026-12-01T10:00:00.000Z";
const T2 = "2026-12-09T10:00:00.000Z";

let role = "owner";
let tenant: { id: string; name: string } | null = { id: "t1", name: "Delta" };
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: tenant,
      active_store: null,
      active_role_code: role,
      memberships: tenant
        ? [{ tenant_id: tenant.id, role_code: role, store_access_kind: "all" }]
        : [],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const brandsRead = vi.fn();
const createWrite = vi.fn();
const renameWrite = vi.fn();
vi.mock("@/lib/brand-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/brand-queries")>()),
  consoleListCatalogBrands: (...a: unknown[]) => brandsRead(...a),
  consoleCreateCatalogBrand: (...a: unknown[]) => createWrite(...a),
  consoleRenameCatalogBrand: (...a: unknown[]) => renameWrite(...a),
}));
const productsRead = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => productsRead(...a),
  consoleListCatalogCategories: async () => ({ status: 200, data: { items: [] } }),
}));

const brand = (brandId: string, name: string, updatedAt = T1) => ({ brandId, name, updatedAt });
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
    allowedPaths: new Set(["/catalog/products", "/catalog/brands", "/catalog/import"]),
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

function mount(path = "/next/products/brands") {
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
const save = (label: RegExp) =>
  fireEvent.click(within(sheet()).getByRole("button", { name: label }));

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  tenant = { id: "t1", name: "Delta" };
  brandsRead.mockReset();
  brandsRead.mockResolvedValue(list(brand(B1, "Acme"), brand(B2, "Bravo"), brand(B3, "Café")));
  createWrite.mockReset();
  renameWrite.mockReset();
  productsRead.mockReset();
  productsRead.mockResolvedValue(ok({ items: [], next_cursor: null }));
});
afterEach(() => cleanup());

describe("AC1 roles and the view", () => {
  test("owner: the Brands tab is current, the whole list in the server's order, Add and Rename", async () => {
    mount();
    const rows = await screen.findAllByRole("row");
    expect(rows.slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual([
      "Acme",
      "Bravo",
      "Café",
    ]);
    const tab = screen.getByRole("link", { name: "Brands" });
    expect(tab.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "Add brand" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename the brand Bravo" })).toBeTruthy();
    expect(screen.getByText("Showing 3 of 3 brands")).toBeTruthy();
    // One read, and no product list under the Brands view.
    expect(brandsRead).toHaveBeenCalledTimes(1);
    expect(productsRead).not.toHaveBeenCalled();
    // The classic Brands link is gone; import stays.
    expect(screen.queryByRole("link", { name: /current console/i })).toBeNull();
    expect(document.querySelector('a[href="/catalog/brands"]')).toBeNull();
    expect(document.title).toContain("Brands");
  });

  test("store manager reads the list but has no Add and no Rename", async () => {
    role = "store_manager";
    mount();
    await screen.findByText("Acme");
    expect(screen.queryByRole("button", { name: "Add brand" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Rename/ })).toBeNull();
  });

  test("store staff: the access card, and no read", async () => {
    role = "store_staff";
    mount();
    await screen.findByText(/not available|can't|cannot/i);
    expect(brandsRead).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Brands" })).toBeNull();
  });

  test("no tenant: the scope prompt, never an empty list", async () => {
    tenant = null;
    role = "owner";
    mount();
    expect(await screen.findByText("Choose a tenant to manage its brands.")).toBeTruthy();
    expect(brandsRead).not.toHaveBeenCalled();
  });
});

describe("list states", () => {
  test("a local search narrows the list, says how many, and can be cleared", async () => {
    mount();
    await screen.findByText("Acme");
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a brand" }), {
      target: { value: "  CAF " },
    });
    expect(screen.queryByText("Acme")).toBeNull();
    expect(screen.getByText("Café")).toBeTruthy();
    expect(screen.getByText("Showing 1 of 3 brands")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(screen.getByText("No brand matches")).toBeTruthy();
    fireEvent.click(
      within(screen.getByText("No brand matches").closest("section") as HTMLElement).getByRole(
        "button",
      ),
    );
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(brandsRead).toHaveBeenCalledTimes(1);
  });

  test("a brand's name opens the Catalog filtered to it", async () => {
    mount();
    fireEvent.click(await screen.findByRole("link", { name: "Bravo" }));
    await waitFor(() => expect(where()).toBe(`/next/products?brand=${B2}`));
  });

  test("an empty list says so in words", async () => {
    brandsRead.mockResolvedValue(list());
    mount();
    expect(await screen.findByText("No brands yet")).toBeTruthy();
    expect(screen.getByText("This tenant has no brands yet.")).toBeTruthy();
  });

  test("a failed read names the request id and retries on request only", async () => {
    brandsRead.mockResolvedValueOnce(fail(500));
    mount();
    expect(await screen.findByText("req-7")).toBeTruthy();
    expect(brandsRead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Acme")).toBeTruthy();
    expect(brandsRead).toHaveBeenCalledTimes(2);
  });

  test("a 404 read is the non-disclosing not available", async () => {
    brandsRead.mockResolvedValue(fail(404));
    mount();
    expect(await screen.findByText("Not available")).toBeTruthy();
  });
});

describe("AC2 AC3 create", () => {
  test("an empty name is refused before sending, with focus on the field", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Add brand" }));
    expect(where()).toBe("/next/products/brands?panel=brand-new");
    type("   ");
    save(/Add brand/);
    expect(await within(sheet()).findByText("Enter the brand name.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(nameField()));
    expect(createWrite).not.toHaveBeenCalled();
  });

  test("one keyed POST with the trimmed name; saved closes, says so, reads the list again", async () => {
    createWrite.mockResolvedValue(ok(brand(B3, "Delta Foods"), 201));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Add brand" }));
    type("  Delta Foods ");
    save(/Add brand/);
    await waitFor(() => expect(createWrite).toHaveBeenCalledTimes(1));
    const [name, key] = createWrite.mock.calls[0];
    expect(name).toBe("Delta Foods");
    expect(typeof key).toBe("string");
    expect(key).not.toBe("");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe("/next/products/brands");
    expect(screen.getByText("Brand added")).toBeTruthy();
    await waitFor(() => expect(brandsRead).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add brand" })),
    );
  });

  test("a taken name is an error on the field", async () => {
    createWrite.mockResolvedValue(fail(409, "brand_name_conflict"));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Add brand" }));
    type("Acme");
    save(/Add brand/);
    expect(await within(sheet()).findByText("A brand with this name already exists.")).toBeTruthy();
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
  });

  test("an unclear answer keeps the key: the manual retry replays it; nothing retries alone", async () => {
    createWrite.mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(ok(brand(B3, "Zed"), 201));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Add brand" }));
    type("Zed");
    save(/Add brand/);
    expect(await within(sheet()).findByText(/may have been carried out/)).toBeTruthy();
    expect(within(sheet()).getByText("req-7")).toBeTruthy();
    expect(createWrite).toHaveBeenCalledTimes(1);
    save(/Add brand/);
    await waitFor(() => expect(createWrite).toHaveBeenCalledTimes(2));
    expect(createWrite.mock.calls[1][1]).toBe(createWrite.mock.calls[0][1]);
  });

  test("closing a form with changes asks first; Keep editing keeps it", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Add brand" }));
    type("Half typed");
    fireEvent.click(within(sheet()).getByRole("button", { name: "Cancel" }));
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect(nameField()).toHaveProperty("value", "Half typed");
  });

  test("Back closes the sheet and stays on the Brands view", async () => {
    const router = mount();
    fireEvent.click(await screen.findByRole("button", { name: "Add brand" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe("/next/products/brands");
  });
});

describe("AC2 AC3 rename", () => {
  const openRename = async (name: string) => {
    fireEvent.click(await screen.findByRole("button", { name: `Rename the brand ${name}` }));
  };

  test("one PATCH with the name and the brand's updatedAt as read; saved says so", async () => {
    renameWrite.mockResolvedValue(ok(brand(B2, "Bravo Plus", T2)));
    mount();
    await openRename("Bravo");
    expect(where()).toBe(`/next/products/brands?panel=brand-rename%3A${B2}`);
    expect(nameField()).toHaveProperty("value", "Bravo");
    type("Bravo Plus ");
    save(/Save name/);
    await waitFor(() => expect(renameWrite).toHaveBeenCalledTimes(1));
    expect(renameWrite.mock.calls[0]).toEqual([B2, "Bravo Plus", T1]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Brand renamed")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Rename the brand Bravo" }),
      ),
    );
  });

  test("stale: the list is read again, the current name shown, the typed name kept; Save sends the new updatedAt", async () => {
    renameWrite
      .mockResolvedValueOnce(fail(409, "stale_write"))
      .mockResolvedValueOnce(ok(brand(B2, "Mine", T2)));
    mount();
    await openRename("Bravo");
    brandsRead.mockResolvedValue(list(brand(B1, "Acme"), brand(B2, "Theirs", T2)));
    type("Mine");
    save(/Save name/);
    expect(await within(sheet()).findByText(/Current name: ⁨?Theirs⁩?/)).toBeTruthy();
    expect(nameField()).toHaveProperty("value", "Mine");
    expect(renameWrite).toHaveBeenCalledTimes(1);
    save(/Save name/);
    await waitFor(() => expect(renameWrite).toHaveBeenCalledTimes(2));
    expect(renameWrite.mock.calls[1]).toEqual([B2, "Mine", T2]);
  });

  test("after a stale answer Save waits for the list re-read, then sends the newer updatedAt", async () => {
    renameWrite
      .mockResolvedValueOnce(fail(409, "stale_write"))
      .mockResolvedValueOnce(ok(brand(B2, "Mine", T2)));
    mount();
    await openRename("Bravo");
    let answer: (v: unknown) => void = () => {};
    brandsRead.mockReturnValueOnce(
      new Promise((r) => {
        answer = r;
      }),
    );
    type("Mine");
    save(/Save name/);
    const button = () => within(sheet()).getByRole("button", { name: "Save name" });
    await waitFor(() => expect(button()).toHaveProperty("disabled", true));
    await act(async () => answer(list(brand(B1, "Acme"), brand(B2, "Theirs", T2))));
    await waitFor(() => expect(button()).toHaveProperty("disabled", false));
    save(/Save name/);
    await waitFor(() => expect(renameWrite).toHaveBeenCalledTimes(2));
    expect(renameWrite.mock.calls[1]).toEqual([B2, "Mine", T2]);
  });

  test("a stale answer whose re-read brings nothing newer leaves Save usable (never stuck)", async () => {
    renameWrite.mockResolvedValue(fail(409, "stale_write"));
    mount();
    await openRename("Bravo");
    brandsRead.mockResolvedValue(fail(500));
    type("Mine");
    save(/Save name/);
    await within(sheet()).findByText(/changed this brand/);
    await waitFor(() =>
      expect(within(sheet()).getByRole("button", { name: "Save name" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    save(/Save name/);
    await waitFor(() => expect(renameWrite).toHaveBeenCalledTimes(2));
    expect(renameWrite.mock.calls[1]).toEqual([B2, "Mine", T1]);
  });

  test("a background list re-read never moves the updatedAt the rename sends", async () => {
    renameWrite.mockResolvedValue(fail(409, "stale_write"));
    mount();
    await openRename("Bravo");
    brandsRead.mockResolvedValue(list(brand(B1, "Acme"), brand(B2, "Theirs", T2)));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(brandsRead).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(sheet()).getByText("Theirs")).toBeTruthy());
    type("Mine");
    save(/Save name/);
    await waitFor(() => expect(renameWrite).toHaveBeenCalledTimes(1));
    // Someone else's rename is not overwritten unseen: the form's own updatedAt is sent.
    expect(renameWrite.mock.calls[0]).toEqual([B2, "Mine", T1]);
  });

  test("a linked rename when the list read failed says so, with a retry", async () => {
    brandsRead.mockResolvedValueOnce(fail(500));
    mount(`/next/products/brands?panel=brand-rename:${B1}`);
    await waitFor(() =>
      expect(within(sheet()).getByText("Couldn't load the brands.")).toBeTruthy(),
    );
    fireEvent.click(within(sheet()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(nameField()).toHaveProperty("value", "Acme"));
  });

  test("gone: says so and locks the form", async () => {
    renameWrite.mockResolvedValue(fail(404));
    mount();
    await openRename("Bravo");
    brandsRead.mockResolvedValue(list(brand(B1, "Acme")));
    type("Bravo 2");
    save(/Save name/);
    expect(await within(sheet()).findByText(/no longer exists/)).toBeTruthy();
    await waitFor(() =>
      expect(within(sheet()).getByRole("button", { name: "Save name" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
  });

  test("a linked rename of a brand the list does not hold says not available, with no write", async () => {
    mount(`/next/products/brands?panel=brand-rename:${B3.replace("c3", "ff")}`);
    await waitFor(() => expect(within(sheet()).getByText("Not available")).toBeTruthy());
    expect(renameWrite).not.toHaveBeenCalled();
  });

  test("a linked rename opens the form once the list arrives", async () => {
    mount(`/next/products/brands?panel=brand-rename:${B1}`);
    await waitFor(() => expect(nameField()).toHaveProperty("value", "Acme"));
  });

  test("a rename opened while the list loads becomes the form when the list arrives", async () => {
    let answer: (v: unknown) => void = () => {};
    brandsRead.mockReturnValueOnce(
      new Promise((r) => {
        answer = r;
      }),
    );
    const router = mount();
    await act(async () => {
      await router.navigate(`/next/products/brands?panel=brand-rename:${B1}`);
    });
    expect(within(sheet()).queryByRole("textbox")).toBeNull();
    await act(async () => answer(list(brand(B1, "Acme"))));
    await waitFor(() => expect(nameField()).toHaveProperty("value", "Acme"));
  });

  test("a store manager's linked form does not open", async () => {
    role = "store_manager";
    mount("/next/products/brands?panel=brand-new");
    await screen.findByText("Acme");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a draft belongs to its brand: another brand's form starts from its own name", async () => {
    mount();
    await openRename("Acme");
    type("Acme typed");
    fireEvent.click(within(sheet()).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openRename("Bravo");
    expect(nameField()).toHaveProperty("value", "Bravo");
  });
});
