import * as queries from "@/lib/write-off-queries";
import { describe, expect, test } from "vitest";
import { readSource } from "./source-scan";

/**
 * RTV-30 boundary. The write-off screens reach stock only through the RTV-28 operations: never the
 * manual movement or immediate count routes, no ERPNext / Frappe call, no hand-rolled fetch.
 */
const wrapperSrc = readSource("src/lib/write-off-queries.ts");
const all = [
  wrapperSrc,
  ...[
    "src/stock-core/useWriteOffLimit.ts",
    "src/stock-core/writeOffLimitLogic.ts",
    "src/next/org/WriteOffLimit.tsx",
    "src/next/org/WriteOffLimitSheet.tsx",
    "src/next/org/WriteOffLimitWords.tsx",
  ].map(readSource),
];

describe("write-off boundary (RTV-30)", () => {
  test("exactly the wrappers in use are exported", () => {
    const functions = Object.entries(queries)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name)
      .sort();
    expect(functions).toEqual(["getWriteOffLimit", "setWriteOffLimit"]);
  });

  test("the limit is one whole-value PUT with no Idempotency-Key", () => {
    expect(wrapperSrc).toContain('"/api/inventory/v1/settings/write-off-limit"');
    expect(wrapperSrc).not.toContain('"Idempotency-Key"');
    expect(wrapperSrc).not.toMatch(/apiClient\.(POST|PATCH|DELETE)/);
  });

  test("no movement or count route, ERP system or hand-rolled request", () => {
    for (const src of all) {
      expect(src).not.toMatch(/\/movements|\/counts["'`/]|createStockMovement|recordStockCount/);
      expect(src).not.toMatch(/frappe|\/api\/method|\/api\/resource|\bfetch\(|Authorization/i);
    }
  });
});
