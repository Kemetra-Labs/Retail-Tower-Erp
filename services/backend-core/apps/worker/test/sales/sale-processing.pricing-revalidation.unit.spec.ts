/**
 * RTV-20 B5 — `SaleProcessingProcessor` invokes PR-12 price revalidation after
 * commit and never fails or dead-letters sale processing when revalidation throws.
 */
const mockRunWithTenantContext = jest.fn();
const mockRevalidateSalePricing = jest.fn();

jest.mock("@data-pulse-2/db", () => {
  const actual = jest.requireActual<typeof import("@data-pulse-2/db")>("@data-pulse-2/db");
  return {
    ...actual,
    runWithTenantContext: (...args: unknown[]) => mockRunWithTenantContext(...args),
    revalidateSalePricing: (...args: unknown[]) => mockRevalidateSalePricing(...args),
  };
});

import type { Pool } from "pg";

import { SaleProcessingProcessor } from "../../src/sales/sale-processing.processor";

const SALE_ID = "0a000000-0000-7000-8000-000000000010";
const TENANT_ID = "0a000000-0000-7000-8000-000000000020";
const STORE_ID = "0a000000-0000-7000-8000-000000000030";

describe("SaleProcessingProcessor pricing revalidation hook", () => {
  beforeEach(() => {
    mockRunWithTenantContext.mockReset();
    mockRevalidateSalePricing.mockReset();
  });

  it("runs revalidateSalePricing after commit and swallows errors without dead-lettering", async () => {
    const processedAt = new Date("2026-12-10T10:00:00Z");
    const fakeClient = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("SELECT id FROM sales")) return { rows: [{ id: SALE_ID }], rowCount: 1 };
        if (sql.includes("UPDATE sales AS s")) {
          return {
            rows: [{ mismatch_flag: false, processed_at: processedAt, tracking_status: "tracking_unresolved" }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const calls: string[] = [];
    mockRunWithTenantContext.mockImplementation(async (_pool: unknown, _ctx: unknown, fn: (c: unknown) => Promise<unknown>) => {
      calls.push("tx");
      return fn(fakeClient);
    });
    mockRevalidateSalePricing.mockImplementation(async () => {
      calls.push("revalidate");
      throw new Error("boom");
    });
    const logger = { error: jest.fn(), warn: jest.fn() };
    const deadletters = { recordProcessingFailure: jest.fn() };
    const processor = new SaleProcessingProcessor({} as Pool, logger, deadletters);

    const res = await processor.process({ saleId: SALE_ID, tenantId: TENANT_ID, storeId: STORE_ID });

    expect(res).toEqual({
      saleId: SALE_ID,
      mismatchFlag: false,
      processedAt: processedAt.toISOString(),
      applied: true,
    });
    expect(mockRevalidateSalePricing).toHaveBeenCalledWith(fakeClient, {
      saleId: SALE_ID,
      tenantId: TENANT_ID,
      storeId: STORE_ID,
    });
    expect(calls).toEqual(["tx", "tx", "revalidate"]);
    expect(deadletters.recordProcessingFailure).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "pricing.revalidation.failed",
        sale_id: SALE_ID,
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        error_class: "Error",
      }),
      "sale pricing revalidation failed",
    );
  });
});
