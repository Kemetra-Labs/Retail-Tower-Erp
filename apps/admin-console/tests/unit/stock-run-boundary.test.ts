import * as queries from "@/lib/stock-run-queries";
import { describe, expect, test } from "vitest";
import { readSource } from "./source-scan";

/**
 * RTV-41 boundary: the stock reconciliation results use two reads of the generated client and
 * nothing else. No write, no ERPNext call, and no quantity computed in the Console.
 */
const wrapperSrc = readSource("src/lib/stock-run-queries.ts");
const feature = ["src/lib/stockRunLogic.ts", "src/next/books/StockRun.tsx"].map((file) => ({
  file,
  src: readSource(file),
}));

describe("stock reconciliation results boundary (RTV-41)", () => {
  test("exactly the two read wrappers, on the two result paths", () => {
    expect(
      Object.entries(queries)
        .filter(([, value]) => typeof value === "function")
        .map(([name]) => name)
        .sort(),
    ).toEqual(["getStockRun", "listStockRunResults"]);
    const calls = [...wrapperSrc.matchAll(/apiClient\s*\.(\w+)\(\s*"([^"]+)"/g)].map(
      ([, method, path]) => `${method} ${path}`,
    );
    expect(calls).toEqual([
      "GET /api/v1/catalog/erpnext-reconciliation/runs/{runId}",
      "GET /api/v1/catalog/erpnext-reconciliation/runs/{runId}/results",
    ]);
  });

  test("the screen reads through the wrappers and computes no quantity", () => {
    for (const { file, src } of feature) {
      expect(src, file).not.toContain("@/generated/client");
      expect(src, file).not.toMatch(/parseFloat|Number\(|toFixed|useMutation/);
      expect(src, file).not.toMatch(/frappe|\/api\/resource|\/api\/method/i);
    }
  });
});
