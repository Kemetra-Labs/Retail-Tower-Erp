/**
 * RT-1551 — the worker's relation fragments and tenant reads, pinned to the exact SQL text the ERP sync statements
 * named before they composed them. Each call site replaced `<table> <alias>` with `${fragment("<alias>")}`, so a
 * fragment that returns exactly that text keeps every statement byte-identical (the ERP posting consumer's freezes,
 * the posting intent re-drive, the stock and product reconciliation runs, the stock-run sweep).
 *
 * Every use of a fragment outside its owner is listed in apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts.
 * The database behaviour is covered by the worker DB specs (bc/db-package): posting-requested-consumer,
 * posting-resolution-tracking, sale-redrive (and its EXPLAIN spec, which still finds every statement by its text),
 * reconciliation-run, product-reconciliation-run and stock-run-sweep.
 */
import { tenantProductsRelationSql } from "../../src/catalog";
import { stockMovementsRelationSql, trackingIdentitiesRelationSql } from "../../src/inventory";
import { outboxEventsRelationSql } from "../../src/outbox";
import {
  inRedriveWindowSql,
  saleLinesRelationSql,
  saleRefundsRelationSql,
  saleResponsibilitiesRelationSql,
  saleReturnsRelationSql,
  salesRelationSql,
  saleVoidsRelationSql,
} from "../../src/sales";
import { payerAccountRelationSql } from "../../src/settlement";
import { storesRelationSql } from "../../src/stores";
import { listActiveTenantIds, listLiveTenantIds, tenantsRelationSql } from "../../src/tenants";

describe("RT-1551 worker relation fragments", () => {
  it("each returns the table and alias the statements named before", () => {
    expect(salesRelationSql("s")).toBe("sales s");
    expect(salesRelationSql("src")).toBe("sales src");
    expect(salesRelationSql()).toBe("sales");
    expect(saleLinesRelationSql("sl")).toBe("sale_lines sl");
    expect(saleLinesRelationSql("ul")).toBe("sale_lines ul");
    expect(saleResponsibilitiesRelationSql("sr")).toBe("sale_responsibilities sr");
    expect(saleVoidsRelationSql("src")).toBe("sale_voids src");
    expect(saleRefundsRelationSql("src")).toBe("sale_refunds src");
    expect(saleReturnsRelationSql("src")).toBe("sale_returns src");
    expect(payerAccountRelationSql("p")).toBe("payer_account p");
    expect(tenantProductsRelationSql("tp")).toBe("tenant_products tp");
    expect(tenantProductsRelationSql("p")).toBe("tenant_products p");
    expect(stockMovementsRelationSql("sm")).toBe("stock_movements sm");
    expect(trackingIdentitiesRelationSql("i")).toBe("tracking_identities i");
    expect(tenantsRelationSql("t")).toBe("tenants t");
    expect(storesRelationSql("s")).toBe("stores s");
    expect(outboxEventsRelationSql("o")).toBe("outbox_events o");
  });

  it("the re-drive age window keeps its text and its $2 / $3 placeholders", () => {
    expect(inRedriveWindowSql("src.created_at")).toBe(
      `src.created_at < now() - ($2::bigint * interval '1 millisecond')
          AND src.created_at >= now() - ($3::bigint * interval '1 millisecond')`,
    );
  });
});

describe("RT-1551 tenants port: the sweeps' tenant id reads", () => {
  function client(ids: string[]): { query: jest.Mock } {
    return { query: jest.fn(async () => ({ rows: ids.map((id) => ({ id })), rowCount: ids.length })) };
  }

  it("listLiveTenantIds runs the sale re-drive's read on the caller's client", async () => {
    const c = client(["a", "b"]);
    await expect(listLiveTenantIds(c)).resolves.toEqual(["a", "b"]);
    expect(c.query).toHaveBeenCalledTimes(1);
    expect(c.query.mock.calls[0]).toEqual([`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`]);
  });

  it("listActiveTenantIds runs the stock-run sweep's read on the caller's client", async () => {
    const c = client(["a"]);
    await expect(listActiveTenantIds(c)).resolves.toEqual(["a"]);
    expect(c.query.mock.calls[0]).toEqual([
      `SELECT id FROM tenants
            WHERE deleted_at IS NULL AND status = 'active'
            ORDER BY id`,
    ]);
  });
});
