import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CAIRO_STORE,
  PRODUCT_1,
  PRODUCT_2,
  categories,
  ctx,
  page,
  product,
  storeView,
} from "./catalog-fixtures";

const consoleListCatalogProducts = vi.fn();
const consoleListCatalogCategories = vi.fn();
const consoleGetCatalogProduct = vi.fn();
vi.mock("@/lib/catalog-queries", () => ({
  consoleListCatalogProducts: (...a: unknown[]) => consoleListCatalogProducts(...a),
  consoleListCatalogCategories: (...a: unknown[]) => consoleListCatalogCategories(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => consoleGetCatalogProduct(...a),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { CatalogProductList } from "@/catalog/CatalogProductList";
import { createQueryClient } from "@/lib/query";

/**
 * RT-1707 (Premium Living, DESIGN.md §14.6): the contextual inspector of the
 * catalog list. It reads the list row only, is closed by default, asks for
 * nothing when closed or open, and keeps the role gates and the full detail
 * route. The tests cover both placements: a dialog below 1280px (the jsdom
 * default has no `matchMedia`) and an aside beside the list from 1280px.
 */
function renderList(entry = "/catalog/products") {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/catalog/products" element={<CatalogProductList />} />
          <Route path="/catalog/products/:productId" element={<p>detail</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function rowsReady(): Promise<HTMLElement> {
  let grid: HTMLElement | undefined;
  await waitFor(() => {
    grid = screen.getByRole("list", { name: /items, by name from a to z/i });
    expect(grid.getAttribute("aria-busy")).not.toBe("true");
  });
  return grid as HTMLElement;
}

const inspectButton = (name: string) => screen.getByRole("button", { name: `Inspect ${name}` });

/** Makes `(min-width: 1280px)` match, as a wide window does. */
function wideWindow(matches: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

const original = window.matchMedia;

describe("CatalogInspector (RT-1707)", () => {
  beforeEach(() => {
    consoleListCatalogProducts.mockReset();
    consoleListCatalogCategories.mockReset();
    consoleGetCatalogProduct.mockReset();
    activeContext.mockReset();
    activeContext.mockReturnValue(ctx());
    consoleListCatalogCategories.mockResolvedValue(categories);
    consoleListCatalogProducts.mockResolvedValue(
      page([product(), product({ productId: PRODUCT_2, name: "Loose tea", brandName: "Tea Co" })]),
    );
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  test("closed by default: no dialog, no aside, every Inspect is not pressed, no detail read", async () => {
    renderList();
    await rowsReady();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    for (const name of ["Mineral water 1.5L", "Loose tea"]) {
      expect(inspectButton(name).getAttribute("aria-pressed")).toBe("false");
    }
    expect(consoleGetCatalogProduct).not.toHaveBeenCalled();
    expect(consoleListCatalogProducts).toHaveBeenCalledTimes(1);
  });

  test("below 1280px Inspect opens a dialog with the row's own values and makes no request", async () => {
    renderList();
    await rowsReady();
    fireEvent.click(inspectButton("Loose tea"));
    const dialog = await screen.findByRole("dialog", { name: "Loose tea" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(within(dialog).getByText("Item preview")).toBeDefined();
    expect(within(dialog).getByText("Tenant price")).toBeDefined();
    expect(within(dialog).getByText("10.50 EGP")).toBeDefined();
    expect(within(dialog).getByText("Tea Co")).toBeDefined();
    expect(within(dialog).getByText("SKU-0042").closest("bdi")?.getAttribute("dir")).toBe("ltr");
    // The tenant has no store in scope: no store price, no availability.
    expect(within(dialog).queryByText("Price in this store")).toBeNull();
    expect(within(dialog).queryByText("Available")).toBeNull();
    expect(inspectButton("Loose tea").getAttribute("aria-pressed")).toBe("true");
    expect(consoleGetCatalogProduct).not.toHaveBeenCalled();
    expect(consoleListCatalogProducts).toHaveBeenCalledTimes(1);
  });

  test("the full page stays one link away, and Escape closes the dialog", async () => {
    renderList();
    await rowsReady();
    fireEvent.click(inspectButton("Mineral water 1.5L"));
    const dialog = await screen.findByRole("dialog");
    const full = within(dialog).getByRole("link", { name: "Open the full item page" });
    expect(full.getAttribute("href")).toBe(`/catalog/products/${PRODUCT_1}`);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(inspectButton("Mineral water 1.5L").getAttribute("aria-pressed")).toBe("false");
  });

  test("a store in scope shows the server-resolved store price, availability, tax and deviation", async () => {
    activeContext.mockReturnValue(ctx("store_manager", "t1", CAIRO_STORE));
    consoleListCatalogProducts.mockResolvedValue(
      page([
        product({
          storeView: storeView({
            hasOverride: true,
            effectiveActive: false,
            effectiveTaxCategory: "reduced",
          }),
        }),
      ]),
    );
    renderList();
    await rowsReady();
    fireEvent.click(inspectButton("Mineral water 1.5L"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Price in this store")).toBeDefined();
    expect(within(dialog).getByText("12.00 EGP")).toBeDefined();
    expect(within(dialog).getByText("10.50 EGP")).toBeDefined();
    expect(within(dialog).getByText("Not available")).toBeDefined();
    expect(within(dialog).getByText("Store-specific")).toBeDefined();
    expect(within(dialog).getByText("Tax category in this store")).toBeDefined();
    expect(within(dialog).getByText("reduced")).toBeDefined();
    expect(consoleGetCatalogProduct).not.toHaveBeenCalled();
  });

  test("a store card without its storeView shows no store price, never the tenant's", async () => {
    activeContext.mockReturnValue(ctx("store_manager", "t1", CAIRO_STORE));
    renderList();
    await rowsReady();
    fireEvent.click(inspectButton("Mineral water 1.5L"));
    const dialog = await screen.findByRole("dialog");
    const store = within(dialog).getByText("Price in this store").closest("div");
    expect(store?.textContent).toContain("—");
    expect(store?.textContent).not.toContain("10.50");
  });

  test("from 1280px the inspector sits beside the list: a labelled aside, toggled by the same button", async () => {
    wideWindow(true);
    const { container } = renderList();
    await rowsReady();
    fireEvent.click(inspectButton("Loose tea"));
    const aside = await screen.findByRole("complementary", { name: "Loose tea" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector(".catalog-split--inspecting")).not.toBeNull();
    expect(within(aside).getByRole("link", { name: "Open the full item page" })).toBeDefined();
    // The sage row is the selected one, and only that one.
    const rows = container.querySelectorAll(".catalog-card.is-selected");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("Loose tea");
    // Pressing it again, or Close, collapses the inspector.
    fireEvent.click(inspectButton("Loose tea"));
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(inspectButton("Loose tea"));
    fireEvent.click(
      within(await screen.findByRole("complementary")).getByRole("button", { name: "Close" }),
    );
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(container.querySelector(".catalog-split--inspecting")).toBeNull();
  });

  test("the inspector closes by itself when its row leaves the list, and asks for nothing", async () => {
    wideWindow(true);
    renderList();
    await rowsReady();
    fireEvent.click(inspectButton("Loose tea"));
    await screen.findByRole("complementary");
    consoleListCatalogProducts.mockResolvedValue(page([product()]));
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "any" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(consoleListCatalogProducts).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(consoleGetCatalogProduct).not.toHaveBeenCalled();
  });

  test("store_manager can inspect but has no import link; owner has both", async () => {
    activeContext.mockReturnValue(ctx("store_manager"));
    const first = renderList();
    await rowsReady();
    expect(inspectButton("Mineral water 1.5L")).toBeDefined();
    expect(screen.queryByRole("link", { name: /import/i })).toBeNull();
    first.unmount();

    activeContext.mockReturnValue(ctx("owner"));
    renderList();
    await rowsReady();
    expect(inspectButton("Mineral water 1.5L")).toBeDefined();
    expect(screen.getByRole("link", { name: /import/i })).toBeDefined();
  });

  test("store_staff has no read, no row, no inspector and no request for a hidden panel", async () => {
    activeContext.mockReturnValue(ctx("store_staff"));
    renderList();
    expect(await screen.findByText("These items are not available to you.")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Inspect/ })).toBeNull();
    expect(consoleListCatalogProducts).not.toHaveBeenCalled();
    expect(consoleListCatalogCategories).not.toHaveBeenCalled();
    expect(consoleGetCatalogProduct).not.toHaveBeenCalled();
  });
});
