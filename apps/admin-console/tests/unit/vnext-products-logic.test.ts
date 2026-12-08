import { allowedLink } from "@/next/links";
import {
  canReadTrackingProfile,
  orderStores,
  productLinks,
  productPath,
  readableProductId,
  rowCode,
  rowPrice,
  storeValuesPath,
  viewOf,
  workspaceLinks,
} from "@/next/products/logic";
import { describe, expect, test } from "vitest";

/** RT-1735 the pure rules of the Products workspace (S1): links, values and routes. */
const P = "0190f000-0000-7000-8000-0000000000a1";
const S = "11111111-1111-4111-8111-111111111111";
const ALL = new Set(["/catalog/products", "/inventory"]);
const summary = {
  productId: P,
  name: "Oil",
  status: "active" as const,
  categoryId: null,
  categoryName: null,
  brandId: null,
  brandName: null,
  primarySku: null,
  primaryBarcode: null,
  defaultPrice: { amount: "10.00", currencyCode: "EGP" },
  taxCategory: "standard",
  trackingMode: "none" as const,
  updatedAt: "2026-12-06T10:00:00Z",
};

describe("AC7 a deeper page is checked against its nav parent", () => {
  test("a product's stock detail resolves to Inventory", () => {
    const to = `/inventory/stores/${S}/products/${P}`;
    expect(allowedLink(to, new Set(["/inventory"]))).toBe(to);
    expect(allowedLink(to, new Set(["/catalog/products"]))).toBeNull();
  });
  test("a product's classic pages resolve to Products, hash included", () => {
    expect(allowedLink(`/catalog/products/${P}/edit`, new Set(["/catalog/products"]))).toBe(
      `/catalog/products/${P}/edit`,
    );
    expect(allowedLink(`/catalog/products/${P}#x`, new Set())).toBeNull();
  });
  test("a sibling nav entry is not widened by its prefix", () => {
    expect(allowedLink("/inventory/redistribution", new Set(["/inventory"]))).toBeNull();
  });
});

describe("AC6 product links by role", () => {
  const base = { productId: P, retired: false, storeId: null as string | null, allowed: ALL };
  const keys = (role: string, over: Partial<typeof base> = {}) =>
    productLinks({ ...base, ...over, role }).map(([, k]) => k);
  test("owner and tenant admin: edit, retire, codes, store values", () => {
    expect(keys("owner")).toEqual(["edit", "retire", "identifiers", "storeValues"]);
    expect(keys("tenant_admin")).toEqual(["edit", "retire", "identifiers", "storeValues"]);
  });
  test("store manager: store values only", () => {
    expect(keys("store_manager")).toEqual(["storeValues"]);
  });
  test("retired: no write link, stock detail stays", () => {
    expect(keys("owner", { retired: true, storeId: S })).toEqual(["stock"]);
  });
  test("store staff and unknown roles: nothing", () => {
    expect(keys("store_staff", { storeId: S })).toEqual([]);
  });
  test("stock detail needs a store in scope", () => {
    expect(keys("owner", { storeId: S })).toContain("stock");
    expect(keys("owner")).not.toContain("stock");
  });
});

describe("routes and values", () => {
  test("view and id", () => {
    expect(viewOf(undefined)).toBe("catalog");
    expect(viewOf("product")).toBe("product");
    expect(viewOf("brands")).toBe("catalog");
    expect(readableProductId(P)).toBe(P);
    expect(readableProductId("x")).toBeNull();
    expect(productPath(P)).toBe(`/next/products/product/${P}`);
  });
  test("workspace links follow the nav model", () => {
    expect(workspaceLinks(new Set(["/catalog/brands"]))).toEqual([["/catalog/brands", "brands"]]);
  });
  test("AC3 the price is the tenant's with All stores, the store's resolved one with a store", () => {
    expect(rowPrice(summary, false)).toEqual({ known: true, money: summary.defaultPrice });
    expect(rowPrice(summary, true)).toEqual({ known: false, money: null });
    const withView = {
      ...summary,
      storeView: {
        storeId: S,
        effectivePrice: null,
        effectiveActive: true,
        effectiveTaxCategory: "standard",
        hasOverride: false,
      },
    };
    expect(rowPrice(withView, true)).toEqual({ known: true, money: null });
  });
  test("the row code prefers the SKU, then the barcode", () => {
    expect(rowCode({ primarySku: "A", primaryBarcode: "1" })).toEqual({ kind: "sku", value: "A" });
    expect(rowCode({ primarySku: null, primaryBarcode: "01" })).toEqual({
      kind: "barcode",
      value: "01",
    });
    expect(rowCode({ primarySku: null, primaryBarcode: null }).kind).toBe("none");
  });
});

describe("RT-1740 (S2) store values and tracking profile rules", () => {
  test("the drawer's deep link is the product page with panel=stores", () => {
    expect(storeValuesPath(P)).toBe(`/next/products/product/${P}?panel=stores`);
  });
  test("the store in scope comes first; nothing is added or dropped", () => {
    const a = { storeId: "a" };
    const b = { storeId: S };
    const c = { storeId: "c" };
    expect(orderStores([a, b, c], S.toUpperCase())).toEqual([b, a, c]);
    expect(orderStores([a, b, c], null)).toEqual([a, b, c]);
    expect(orderStores([a, c], S)).toEqual([a, c]);
  });
  test("only owner and tenant admin may read the tracking profile", () => {
    expect(canReadTrackingProfile("owner")).toBe(true);
    expect(canReadTrackingProfile("tenant_admin")).toBe(true);
    for (const r of ["store_manager", "store_staff", "platform_admin", "", null, undefined]) {
      expect(canReadTrackingProfile(r)).toBe(false);
    }
  });
});
