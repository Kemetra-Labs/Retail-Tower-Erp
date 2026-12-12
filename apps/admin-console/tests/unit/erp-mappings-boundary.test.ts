import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as queries from "@/lib/erp-mapping-queries";
import { describe, expect, test } from "vitest";

/**
 * RT-725 boundary. The mapping screens consume exactly the ten Backend-Core
 * mapping operations (seven, plus the three RT-1574 transit ones, RT-1648) through the generated client: no call to ERPNext, Frappe
 * or the Connector, no hand-rolled fetch, no Authorization header (cookie
 * session only), and no catalog product read (no contract exists yet, so no
 * free-text product id is ever offered). Static source scan; code checks strip
 * comments.
 */
const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

// RT-1750: the classic src/erp-mappings screens are retired; the scan follows the moved hooks and
// logic (lib, RT-1784) and the VNext Books › Links views that replace them.
const featureSrc = withoutComments(
  [
    "src/lib/erpMappingLogic.ts",
    "src/lib/useErpMappings.ts",
    "src/next/books/Links.tsx",
    "src/next/books/LinkPlaces.tsx",
    "src/next/books/LinkSheets.tsx",
    "src/next/books/LinkWrites.tsx",
  ]
    .map((f) => readFileSync(join(process.cwd(), f), "utf8"))
    .join("\n"),
);
const wrapperSrc = withoutComments(
  readFileSync(join(process.cwd(), "src/lib/erp-mapping-queries.ts"), "utf8"),
);

describe("ERPNext mapping boundary (RT-725)", () => {
  test("exactly the ten mapping wrappers are exported", () => {
    const functions = Object.entries(queries)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name)
      .sort();
    expect(functions).toEqual([
      "tenantAdminConfirmErpnextItemMapping",
      "tenantAdminGetErpnextTransitWarehouseMapping",
      "tenantAdminListErpnextItemMappings",
      "tenantAdminListErpnextWarehouseMappings",
      "tenantAdminRetireErpnextItemMapping",
      "tenantAdminRetireErpnextTransitWarehouseMapping",
      "tenantAdminRetireErpnextWarehouseMapping",
      "tenantAdminSetErpnextTransitWarehouseMapping",
      "tenantAdminSetErpnextWarehouseMapping",
      "tenantAdminSuggestErpnextItemMapping",
    ]);
  });

  test("every path is a Backend-Core catalog mapping path; GET and POST only", () => {
    const paths = [...wrapperSrc.matchAll(/apiClient\.(\w+)\(\s*"([^"]+)"/g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(paths).toHaveLength(10);
    for (const [method, path] of paths) {
      expect(["GET", "POST"]).toContain(method);
      expect(path).toMatch(
        /^\/api\/v1\/catalog\/erpnext-((item|warehouse)-mappings|transit-warehouse-mapping)(\/\{id\}\/(confirm|retire))?$/,
      );
    }
  });

  test("the feature never calls the client, fetch, ERPNext or the Connector directly", () => {
    expect(featureSrc).not.toMatch(/apiClient\./);
    for (const src of [featureSrc, wrapperSrc]) {
      expect(src).not.toMatch(/\bfetch\s*\(/);
      expect(src).not.toMatch(/XMLHttpRequest|axios/);
      expect(src).not.toMatch(/[Aa]uthorization\s*:/);
      expect(src).not.toMatch(/\/api\/resource\/|\/api\/method\/|frappe/i);
      expect(src).not.toContain("/api/connector/");
    }
  });

  test("no direct catalog read and no free-text product field", () => {
    expect(featureSrc).not.toMatch(
      /tenant-products|listTenantProducts|catalog\/products|consoleListCatalogProducts/,
    );
    // RT-767: the product id sent with a suggestion is never typed. In VNext Books › Links it is the
    // product chosen in the shared catalog finder, the only way this feature reads the catalog.
    expect(featureSrc).toContain("tenant_product_id: draft.product.productId");
    expect(featureSrc).toContain('from "../panel/ProductFind"');
  });
});
