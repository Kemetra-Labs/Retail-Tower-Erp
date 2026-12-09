import {
  BRAND_NEW,
  brandById,
  brandProductsPath,
  brandReadKind,
  filterBrands,
  isBrandPanel,
  renameIdOf,
  renameValue,
} from "@/next/products/brandsLogic";
import { viewOf } from "@/next/products/logic";
import { describe, expect, test } from "vitest";

/** RT-1743 (S5) the Brands view's pure rules. */
const B1 = "0190F000-0000-7000-8000-0000000000C1";
const brands = [
  { brandId: B1.toLowerCase(), name: "Acme", updatedAt: "2026-12-01T10:00:00Z" },
  { brandId: "0190f000-0000-7000-8000-0000000000c2", name: "Café Noir", updatedAt: "x" },
];

describe("route and panel values", () => {
  test("brands is a view of the workspace", () => {
    expect(viewOf("brands")).toBe("brands");
  });
  test("a rename value carries its brand id; other values are not renames", () => {
    expect(renameValue("abc")).toBe("brand-rename:abc");
    expect(renameIdOf("brand-rename:abc")).toBe("abc");
    expect(renameIdOf(BRAND_NEW)).toBeNull();
    expect(renameIdOf("edit")).toBeNull();
    expect(renameIdOf(null)).toBeNull();
    expect(isBrandPanel(BRAND_NEW)).toBe(true);
    expect(isBrandPanel("brand-rename:abc")).toBe(true);
    expect(isBrandPanel("stores")).toBe(false);
  });
  test("a brand's products are the Catalog's brand filter; a non-UUID opens the plain Catalog", () => {
    expect(brandProductsPath(B1)).toBe(`/next/products?brand=${B1.toLowerCase()}`);
    expect(brandProductsPath("nope")).toBe("/next/products");
  });
});

describe("list", () => {
  test("search ignores case and outer spaces; empty shows every brand", () => {
    expect(filterBrands(brands, "  CAF ").map((b) => b.name)).toEqual(["Café Noir"]);
    expect(filterBrands(brands, "").length).toBe(2);
    expect(filterBrands(brands, "zzz")).toEqual([]);
  });
  test("a brand is found by id without case", () => {
    expect(brandById(brands, B1)?.name).toBe("Acme");
    expect(brandById(brands, null)).toBeUndefined();
    expect(brandById(brands, "other")).toBeUndefined();
  });
  test("a failed read: 404 not available, 401 session, anything else a failure", () => {
    expect(brandReadKind(404)).toBe("not-found");
    expect(brandReadKind(401)).toBe("session");
    expect(brandReadKind(500)).toBe("failed");
    expect(brandReadKind(0)).toBe("failed");
  });
});
