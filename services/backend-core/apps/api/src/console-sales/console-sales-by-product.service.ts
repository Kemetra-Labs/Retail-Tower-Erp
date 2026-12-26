/**
 * ConsoleSalesByProductService — RTV-167: what was sold by product, with totals by payment type
 * (`console-sales-by-product.openapi.yaml`). Read only.
 *
 * DATA ACCESS — raw parameterized SQL under `runWithTenantContext` (tenant RLS).
 *   - Tenant: RLS plus an explicit `tenant_id` predicate on every table; the tenant is the session's.
 *   - Store: the fact tables carry tenant-only RLS, so the operator-surface store scope
 *     (`operator-store-scope.ts`, the `console-sales` rule) is applied here; a `store_id` outside it,
 *     or not a store of the tenant, is `StoreNotInScopeError` (→ 404). An empty scope matches nothing.
 *   - One snapshot: the product page, the totals and the payments are one statement.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { productsWithCategories } from "../catalog";
import { callerStoreScope, inStoreScope, MembershipRepository, scopeStoreIds } from "../context";
import { PG_POOL } from "../database";
import { readSalesByProduct } from "../sales";
import { allStoreZones } from "../stores";
import { moneyTotals, productRow, type PaymentTotal, type ProductSales, type SalesByProductTotals } from "./console-sales-by-product.projections";
import {
  decodeSalesByProductCursor,
  encodeSalesByProductCursor,
  type ByProductCursorBinding,
} from "./console-sales-by-product.query";
import { StoreNotInScopeError, type ScopedReadInput } from "./console-sales.service";

export interface SalesByProductInput extends ScopedReadInput {
  /** Lower case; null for every store in the caller's scope. */
  readonly storeId: string | null;
  readonly from: string;
  readonly to: string;
  readonly cursor: string | null;
  readonly pageSize: number;
}

export interface ConsoleSalesByProduct {
  readonly scope: "store" | "all_in_scope";
  readonly storeRef: string | null;
  readonly from: string;
  readonly to: string;
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly totals: readonly SalesByProductTotals[];
  readonly payments: readonly PaymentTotal[];
  readonly items: readonly ProductSales[];
  readonly nextCursor: string | null;
}

@Injectable()
export class ConsoleSalesByProductService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  async byProduct(input: SalesByProductInput): Promise<ConsoleSalesByProduct> {
    const binding: ByProductCursorBinding = {
      tenantId: input.tenantId,
      storeId: input.storeId,
      from: input.from,
      to: input.to,
      pageSize: input.pageSize,
    };
    const after = input.cursor === null ? null : decodeSalesByProductCursor(binding, input.cursor);
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      const stores = await this.scopedStores(client, input);
      const asOf = await client.query<{ as_of: Date }>(`SELECT clock_timestamp() AS as_of`);
      const { rows, money } = await readSalesByProduct(client, {
        tenantId: input.tenantId,
        stores,
        from: input.from,
        to: input.to,
        after,
        limit: input.pageSize + 1,
      });
      const page = rows.slice(0, input.pageSize);
      const refs = [...new Set(page.flatMap((r) => (r.productRef === null ? [] : [r.productRef])))];
      const names = new Map((await productsWithCategories(client, input.tenantId, refs)).map((p) => [p.product_ref, p.name]));
      return {
        scope: input.storeId === null ? "all_in_scope" : "store",
        storeRef: input.storeId,
        from: input.from,
        to: input.to,
        asOf: asOf.rows[0]!.as_of.toISOString(),
        completeness: "received_only",
        ...moneyTotals(money),
        items: page.map((r) => productRow(r, names)),
        nextCursor: rows.length > page.length ? encodeSalesByProductCursor(binding, page[page.length - 1]!) : null,
      };
    });
  }

  /** The one in-scope `store_id` (a store of the tenant), else every store of the caller's scope. */
  private async scopedStores(client: PoolClient, input: SalesByProductInput): Promise<{ id: string; timezone: string }[]> {
    const scope = await callerStoreScope(client, this.memberships, input);
    if (input.storeId !== null && !inStoreScope(scope, input.storeId)) throw new StoreNotInScopeError();
    const ids = input.storeId === null ? scopeStoreIds(scope) : [input.storeId];
    const wanted = ids === null ? null : new Set(ids);
    const stores = (await allStoreZones(client, input.tenantId)).filter((s) => wanted === null || wanted.has(s.id));
    if (input.storeId !== null && stores.length === 0) throw new StoreNotInScopeError();
    return stores;
  }
}
