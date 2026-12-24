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
    "src/stock-core/useWriteOffs.ts",
    "src/stock-core/writeOffLogic.ts",
    "src/next/stock/WriteOffs.tsx",
    "src/next/stock/WriteOffView.tsx",
    "src/next/stock/WriteOffDecide.tsx",
    "src/next/stock/WriteOffCreateSheet.tsx",
    "src/next/stock/WriteOffLine.tsx",
    "src/next/stock/WriteOffBatches.tsx",
    "src/next/stock/writeOffParts.tsx",
  ].map(readSource),
];

describe("write-off boundary (RTV-30)", () => {
  test("exactly the wrappers in use are exported", () => {
    const functions = Object.entries(queries)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name)
      .sort();
    expect(functions).toEqual([
      "approveWriteOffRequest",
      "cancelWriteOffRequest",
      "createWriteOffRequest",
      "getWriteOffLimit",
      "getWriteOffRequest",
      "listWriteOffBatches",
      "listWriteOffRequests",
      "rejectWriteOffRequest",
      "setWriteOffLimit",
    ]);
  });

  test("the four request writes carry an Idempotency-Key; the limit PUT carries none", () => {
    expect(wrapperSrc).toContain('"/api/inventory/v1/settings/write-off-limit"');
    expect(wrapperSrc.match(/"Idempotency-Key": idempotencyKey/g)).toHaveLength(2);
    expect(wrapperSrc.match(/apiClient\.POST\(/g)).toHaveLength(4);
    expect(wrapperSrc.match(/apiClient\.PUT\(/g)).toHaveLength(1);
    expect(wrapperSrc).toContain("apiClient.PUT(LIMIT, { body: command, signal })");
    expect(wrapperSrc).not.toMatch(/apiClient\.(PATCH|DELETE)/);
  });

  test("no movement or count route, ERP system or hand-rolled request", () => {
    for (const src of all) {
      // A link to the Console's counts screen is fine; an API count path is not.
      expect(src).not.toMatch(/\/movements|\/api\/[^"'`]*\/counts|createStockMovement/);
      expect(src).not.toContain("recordStockCount");
      expect(src).not.toMatch(/frappe|\/api\/method|\/api\/resource|\bfetch\(|Authorization/i);
    }
  });
});
