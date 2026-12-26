import { code128CompactModules, code128Modules } from "@/lib/code128";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { barPath } from "@/next/network/pairingWriteLogic";
import ProductsPage from "@/next/pages/ProductsPage";
import {
  LAYOUTS,
  isStale,
  labelBars,
  pagesOf,
  shelfPrice,
  storeBarcode,
} from "@/next/products/labelsLogic";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-160 shelf labels: the price is the chosen store's resolved price, a product without a price or
 * a barcode gets no label, and the bars carry the stored number.
 */
const NASR = "11111111-1111-4111-8111-111111111111";
const MAADI = "22222222-2222-4222-8222-222222222222";

let activeStore: { id: string; name: string } | null = null;

vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: activeStore,
      active_role_code: "owner",
      memberships: [{ tenant_id: "t1", role_code: "owner", store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const listRead = vi.fn();
const detailRead = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => listRead(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => detailRead(...a),
}));

const money = (amount: string) => ({ amount, currencyCode: "EGP" });

interface Item {
  id: string;
  name: string;
  barcode: string | null;
  /** The price per store; a store left out has none. */
  prices: Record<string, string>;
  off?: boolean;
}

let items: Item[] = [];
const OIL: Item = {
  id: "p-oil",
  name: "زيت زيتون ١ لتر",
  barcode: "6221033101234",
  prices: { [NASR]: "120.5000", [MAADI]: "131.0000" },
};

const summary = (item: Item, storeId: string) => {
  const price = item.prices[storeId];
  return {
    productId: item.id,
    name: item.name,
    status: "active",
    primarySku: null,
    primaryBarcode: item.barcode,
    defaultPrice: money("999.00"),
    storeView: {
      storeId,
      effectivePrice: price ? money(price) : null,
      effectiveActive: !item.off,
      effectiveTaxCategory: "standard",
      hasOverride: false,
    },
  };
};

const adapter = {
  scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
  allowedPaths: new Set<string>(),
  catalogAsk: null,
} as unknown as VNextAdapter;

function mount() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={["/next/products/labels"]}>
        <ShellProvider
          value={{
            adapter: {
              ...adapter,
              scope: activeStore
                ? {
                    ...adapter.scope,
                    kind: "store",
                    storeId: activeStore.id,
                    storeName: activeStore.name,
                  }
                : adapter.scope,
            },
            workspaces: [],
            pickScope: async () => true,
          }}
        >
          <OverlayRootProvider value={document.body}>
            <Routes>
              <Route path="/next/products/:view?" element={<ProductsPage />} />
            </Routes>
          </OverlayRootProvider>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function preview(...names: string[]) {
  for (const name of names) {
    fireEvent.click(await screen.findByRole("button", { name: `Add ${name}` }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Preview labels" }));
  await screen.findByRole("heading", { name: /^Preview:/ });
}

const prices = () => [...document.querySelectorAll(".d-label-price")].map((e) => e.textContent);
const barPaths = () =>
  [...document.querySelectorAll(".d-label-screen .d-label-bars path")].map((e) =>
    e.getAttribute("d"),
  );

beforeEach(() => {
  activeStore = { id: NASR, name: "Nasr City" };
  items = [OIL];
  listRead.mockReset().mockImplementation(async (query: { q?: string; store_id: string }) => ({
    status: 200,
    data: {
      items: items
        .filter((i) => !query.q || i.barcode === query.q)
        .map((i) => summary(i, query.store_id)),
      nextCursor: null,
    },
  }));
  detailRead.mockReset().mockResolvedValue({ status: 200, data: { identifiers: [] } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the printed price", () => {
  test("is the store's resolved price, never the tenant default", async () => {
    mount();
    await preview(OIL.name);
    expect(prices()).toEqual(["120.50 EGP"]);
    expect(screen.queryByText("999.00 EGP")).toBeNull();
    expect(listRead.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({ store_id: NASR, q: OIL.barcode }),
    );
  });

  test("another store prints its own price", async () => {
    activeStore = { id: MAADI, name: "Maadi" };
    mount();
    await preview(OIL.name);
    expect(prices()).toEqual(["131.00 EGP"]);
  });

  test("is read again at preview, so a change since the product was chosen is printed", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: `Add ${OIL.name}` }));
    items = [{ ...OIL, prices: { [NASR]: "125.0000" } }];
    await preview();
    expect(prices()).toEqual(["125.00 EGP"]);
  });
});

describe("what is not printed", () => {
  test("a product without a price, without a barcode, or off in the store is listed", async () => {
    items = [
      OIL,
      { id: "p-rice", name: "Rice", barcode: "1111", prices: {} },
      { id: "p-salt", name: "Salt", barcode: null, prices: { [NASR]: "5.0000" } },
      { id: "p-tea", name: "Tea", barcode: "2222", prices: { [NASR]: "9.0000" }, off: true },
      { id: "p-gum", name: "Gum", barcode: "3333", prices: { [NASR]: "1.2550" } },
    ];
    mount();
    await preview(OIL.name, "Rice", "Salt", "Tea", "Gum");
    expect(prices()).toEqual(["120.50 EGP"]);
    const listed = screen.getByRole("alert").textContent;
    expect(listed).toContain("Rice: No price in this store");
    expect(listed).toContain("Salt: No barcode in this store");
    expect(listed).toContain("Tea: Not on sale in this store");
    expect(listed).toContain("Gum: The price has more decimals");
  });

  test("a barcode only this store has is used", async () => {
    items = [{ id: "p-salt", name: "Salt", barcode: null, prices: { [NASR]: "5.0000" } }];
    detailRead.mockResolvedValue({
      status: 200,
      data: {
        identifiers: [
          { identifierType: "barcode", value: "999", storeId: MAADI },
          { identifierType: "barcode", value: "4444", storeId: NASR },
        ],
      },
    });
    listRead.mockImplementation(async (query: { q?: string; store_id: string }) => ({
      status: 200,
      data: { items: items.map((i) => summary(i, query.store_id)), nextCursor: null },
    }));
    mount();
    await preview("Salt");
    expect(document.querySelector(".d-label-code")?.textContent).toBe("4444");
  });
});

describe("codes the till could not use", () => {
  test("a code another product on sale answers to is not printed", async () => {
    items = [OIL, { id: "p-b", name: "Rice", barcode: "7777", prices: { [NASR]: "5.0000" } }];
    listRead.mockImplementation(async (query: { q?: string; store_id: string }) => ({
      status: 200,
      // The search for the oil's code also answers with the rice: its store code is the same.
      data: { items: items.map((i) => summary(i, query.store_id)), nextCursor: null },
    }));
    mount();
    await preview(OIL.name);
    expect(prices()).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("Another product has this barcode");
  });

  test("a barcode longer than the search takes is listed, the others still print", async () => {
    const long = "9".repeat(101);
    items = [OIL, { id: "p-long", name: "Long", barcode: long, prices: { [NASR]: "5.0000" } }];
    detailRead.mockResolvedValue({
      status: 200,
      data: { identifiers: [{ identifierType: "barcode", value: long, storeId: null }] },
    });
    mount();
    await preview(OIL.name, "Long");
    expect(prices()).toEqual(["120.50 EGP"]);
    expect(screen.getByRole("alert").textContent).toContain("Long: The barcode is too long");
  });
});

describe("an old preview", () => {
  test("cannot be printed after five minutes", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    mount();
    await preview(OIL.name);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(screen.getByText(/out of date/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Print" })).toBeNull();
    expect(print).not.toHaveBeenCalled();
  });

  test("is out of date when the list shows another price", () => {
    const sheet = {
      labels: [{ productId: "p", name: "n", price: money("1"), barcode: "1", copies: 1 }],
      skipped: [],
      readAt: 0,
    };
    const at = (amount: string) =>
      [{ productId: "p", storeView: { effectivePrice: money(amount) } }] as never;
    expect(isStale(sheet, at("1"), at("2"), 0)).toBe(true);
    // A list older than the preview is not a change since it.
    expect(isStale(sheet, at("2"), at("2"), 0)).toBe(false);
    expect(isStale(sheet, [], [], 0)).toBe(false);
  });
});

describe("the sheet", () => {
  test("Arabic names, the number under the bars, and as many labels as asked", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: `Add ${OIL.name}` }));
    fireEvent.change(screen.getByRole("spinbutton", { name: `Copies of ${OIL.name}` }), {
      target: { value: "3" },
    });
    await preview();
    const names = [...document.querySelectorAll(".d-label-name")].map((e) => e.textContent);
    expect(names).toEqual([OIL.name, OIL.name, OIL.name]);
    expect(barPaths()[0]).toBe(barPath(code128CompactModules("6221033101234") as string, 10, 60));
  });

  test("Print mounts the pages for the printer and calls the browser", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    mount();
    await preview(OIL.name);
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(document.querySelector("body > .d-label-print .d-label-page--a4")).toBeTruthy();
  });

  test("changing the choice drops the preview", async () => {
    mount();
    await preview(OIL.name);
    fireEvent.click(screen.getByRole("button", { name: `Remove ${OIL.name}` }));
    expect(screen.queryByRole("heading", { name: /^Preview:/ })).toBeNull();
  });

  test("a failed read says so and prints nothing", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: `Add ${OIL.name}` }));
    listRead.mockResolvedValue({ status: 500, error: { error: { request_id: "req-1" } } });
    fireEvent.click(screen.getByRole("button", { name: "Preview labels" }));
    expect(await screen.findByText(/could not be read/)).toBeTruthy();
    expect(prices()).toEqual([]);
  });

  test("without one store in scope there is nothing to print and no read", () => {
    activeStore = null;
    mount();
    expect(screen.getByRole("heading", { name: "Choose one store" })).toBeTruthy();
    expect(listRead).not.toHaveBeenCalled();
  });
});

describe("the bars", () => {
  // Read back as the same number by an independent decoder (zxing) when these were recorded.
  test("an EAN-13 and a code with leading zeros", () => {
    expect(code128CompactModules("6221033101234")).toBe(
      "110100111001111000101011011100100100100110001101100011011001101100111011011101011110111011001001110100110010001100011101011",
    );
    expect(code128CompactModules("0006221")).toBe(
      "110100111001101100110010011001000110011101001011110111010011100110110001011101100011101011",
    );
  });

  test("text that is not all digits keeps code set B", () => {
    expect(code128CompactModules("AB-12")).toBe(code128Modules("AB-12"));
  });

  test("a code too long for the paper, or not drawable, gets its number and no bars", () => {
    expect(labelBars("6221033101234", LAYOUTS.roll)).not.toBeNull();
    expect(labelBars("A".repeat(20), LAYOUTS.roll)).toBeNull();
    expect(labelBars("٦٢٢", LAYOUTS.a4)).toBeNull();
  });
});

describe("pure rules", () => {
  test("A4 holds 24 labels a page, a roll one", () => {
    const label = { productId: "p", name: "n", price: money("1"), barcode: "1", copies: 25 };
    expect(pagesOf([label], LAYOUTS.a4).map((p) => p.length)).toEqual([24, 1]);
    expect(pagesOf([label], LAYOUTS.roll)).toHaveLength(25);
  });

  test("no storeView is not a price", () => {
    expect(shelfPrice({ storeView: undefined } as never)).toEqual({ reason: "unread" });
  });

  test("only barcodes of the product or of this store", () => {
    const detail = {
      identifiers: [{ identifierType: "plu", value: "1", storeId: null }],
    } as never;
    expect(storeBarcode(detail, NASR)).toBeNull();
  });
});
