/**
 * ConsoleReorderSuggestionsService — RT-1840: the runtime of `consoleListReorderSuggestions`
 * (`inventory/reorder-suggestions.yaml`; decisions owner-delegated 2026-12-15, RT-1824 c20477 and RT-1840 c20480).
 * Read only: a deterministic reorder proposal per store × product for a person to review. Nothing is written, ordered
 * or sent anywhere, and no model is involved.
 *
 * DATA ACCESS — every read runs in ONE `runWithTenantContext` transaction (tenant RLS, `isPlatformAdmin: false`); the
 * reads this slice adds also carry an explicit `tenant_id` predicate, while the reused `readOpenTransferQuantities`
 * relies on FORCE RLS alone. The tenant is the session's, never the request's (§II, §XII). Each fact is read
 * from its owning module, never by naming another module's table (RT-1453):
 *   - stores (name, status, time zone, creation): `INVENTORY_STORE_DIRECTORY` (inverted port, Stores implements it);
 *   - net units sold: `INVENTORY_SALES_HISTORY` (inverted port, sales implements it);
 *   - carried pairs and product names, lost demand: the catalog port (`availableStoreProducts`,
 *     `lostProductDemandInWindows`);
 *   - on-hand and the sale-effects activation: inventory's own `stock_movements` and `tenant_inventory_settings`;
 *   - inbound in transit: `readOpenTransferQuantities` (RT-1597), reused as is.
 * Every quantity crosses JavaScript as a decimal string; all arithmetic (velocity, cover, the suggestion) is done by
 * ONE statement in SQL `numeric` (`REORDER_SQL`, `reorder-facts.ts`), never with JavaScript numbers.
 *
 * Invariants (the contract's rules, in order):
 *   - Scope: the operator-surface store scope (`operator-store-scope.ts`), live stores only (an inactive store is read).
 *     A `store_id` outside it, of another tenant or soft-deleted is `ReorderNotFoundError` (→ the non-disclosing 404),
 *     checked before any figure is read.
 *   - Window: per store, the 28 complete store-local calendar days ending yesterday (`stores.timezone`, at the
 *     transaction's `now()`). The covered part starts at the latest of the window's first day, the store's first
 *     complete local day and the tenant's first complete local day after sale-effects activation (NULL = not
 *     limiting); `coveredDays` counts it and `shortHistory` says when it is shorter than 28. When that start is after
 *     yesterday (a store created today) the reported `window.from` is clamped to today, the day after `to`, and
 *     `coveredDays` is 0.
 *   - Evaluated pairs: the low-stock rule (live scoped store × an active, non-retired product carried at the store)
 *     AND at least one sale or return line in the covered window or a positive sellable on-hand. Nothing else is listed.
 *   - unitsSold: sold minus returned, only for lines in the pair's stocking unit (the unit of its movements); a line in
 *     any other unit is counted in `unitMismatchLines`, never summed. velocityPerDay = unitsSold / coveredDays.
 *   - coverState: `unknown` (no movement, or a negative sellable on-hand), else `no_recent_sales` (velocity <= 0),
 *     else `ok` with daysOfCover = onHand / velocity.
 *   - suggestedQuantity = max(0, ceil(velocity × target) − onHand − inbound); null when `unknown`, 0 when
 *     `no_recent_sales`. askedButUnavailable is shown beside it and never added to the velocity.
 *   - Order: `ok` by days of cover ascending (exact key), then `no_recent_sales`, then `unknown`; then store, then
 *     product. Keyset paging over that order (`reorder-suggestions.cursor.ts`).
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { MembershipRepository, callerStoreScope, inStoreScope, scopeStoreIds } from "../../context";
import type { ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { INVENTORY_SALES_HISTORY, type InventorySalesHistory } from "../inventory-sales-history.port";
import { INVENTORY_STORE_DIRECTORY, type DirectoryStoreProfile, type InventoryStoreDirectory } from "../inventory-store-directory.port";
import { decodeReorderCursor, encodeReorderCursor, type ReorderCursorBinding, type ReorderKeyset } from "./reorder-suggestions.cursor";
import {
  REORDER_WINDOW_DAYS,
  computeReorderRows,
  readReorderWindows,
  type CoverState,
  type ReorderRow,
  type StoreWindowSpan,
} from "./reorder-facts";

export { REORDER_WINDOW_DAYS, type ReorderRow } from "./reorder-facts";

/** One row on the wire (`ReorderSuggestion`). */
export interface ReorderSuggestion {
  readonly storeId: string;
  readonly storeName: string;
  readonly storeStatus: "active" | "inactive";
  readonly productId: string;
  readonly productName: string;
  readonly stockingUnit: string | null;
  readonly sellableOnHand: string | null;
  readonly inboundInTransit: string;
  readonly unitsSold: string;
  readonly unitMismatchLines: number;
  readonly window: { readonly from: string; readonly to: string };
  readonly coveredDays: number;
  readonly shortHistory: boolean;
  readonly velocityPerDay: string;
  readonly coverState: CoverState;
  readonly daysOfCover: string | null;
  readonly askedButUnavailable: { readonly events: number; readonly quantityRequested: number };
  readonly velocityMayUnderstate: boolean;
  readonly suggestedQuantity: string | null;
}

/** `ConsoleReorderSuggestionList`. */
export interface ConsoleReorderSuggestionList {
  readonly rows: ReorderSuggestion[];
  readonly nextCursor: string | null;
  readonly asOf: string;
  readonly targetCoverDays: number;
  readonly window: { readonly from: string; readonly to: string };
  readonly completeness: "received_only";
  readonly gaps: readonly ["terminals_may_hold_unsent_sales"];
}

/** A `store_id` outside the caller's scope, of another tenant or soft-deleted → 404. */
export class ReorderNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "ReorderNotFoundError";
  }
}

export interface ReorderInput {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  /** Lower-case; null = every store of the scope. */
  readonly storeId: string | null;
  readonly targetCoverDays: number;
  readonly limit: number;
  readonly cursor: string | null;
}

/** The window of an empty scope: the UTC calendar (no store, so no store-local one). */
const UTC_WINDOW_SQL = `
  SELECT ((now() AT TIME ZONE 'UTC')::date - ${REORDER_WINDOW_DAYS})::text AS window_from,
         ((now() AT TIME ZONE 'UTC')::date - 1)::text AS window_to`;

/** A `ReorderRow` as the contract's `ReorderSuggestion`; figures passed through as the statement rendered them. */
export function toReorderSuggestion(row: ReorderRow): ReorderSuggestion {
  return {
    storeId: row.store_id,
    storeName: row.store_name,
    storeStatus: row.store_active ? "active" : "inactive",
    productId: row.product_id,
    productName: row.product_name,
    stockingUnit: row.stocking_unit,
    sellableOnHand: row.on_hand_known ? row.sellable : null,
    inboundInTransit: row.inbound,
    unitsSold: row.units_sold,
    unitMismatchLines: row.mismatch_lines,
    window: { from: row.window_from, to: row.window_to },
    coveredDays: row.covered_days,
    shortHistory: row.covered_days < REORDER_WINDOW_DAYS,
    velocityPerDay: row.velocity,
    coverState: row.cover_state,
    daysOfCover: row.cover_state === "ok" ? row.days_of_cover : null,
    askedButUnavailable: { events: row.asked_events, quantityRequested: row.asked_quantity },
    velocityMayUnderstate: row.may_understate,
    suggestedQuantity: row.cover_state === "unknown" ? null : row.suggested,
  };
}

/** The response's window: the span of every scoped store's window (equal to each one when they share a time zone). */
export function spanOfWindows(windows: readonly StoreWindowSpan[]): { from: string; to: string } | null {
  let from: string | null = null;
  let to: string | null = null;
  for (const w of windows) {
    if (from === null || w.window_from < from) from = w.window_from;
    if (to === null || w.window_to > to) to = w.window_to;
  }
  return from === null || to === null ? null : { from, to };
}

/** The keyset of a page's last row. */
export function keysetOf(row: ReorderRow): ReorderKeyset {
  return { stateRank: row.state_rank, coverKey: row.cover_key, storeId: row.store_id, productId: row.product_id };
}

@Injectable()
export class ConsoleReorderSuggestionsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Inject(INVENTORY_STORE_DIRECTORY) private readonly stores: InventoryStoreDirectory,
    @Inject(INVENTORY_SALES_HISTORY) private readonly sales: InventorySalesHistory,
  ) {}

  /** consoleListReorderSuggestions — one page of the scope's reorder proposals. */
  async list(input: ReorderInput): Promise<ConsoleReorderSuggestionList> {
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      const profiles = await this.scopedStores(client, input);
      const binding: ReorderCursorBinding = {
        tenantId: input.tenantId,
        storeId: input.storeId,
        targetCoverDays: input.targetCoverDays,
      };
      const after = input.cursor === null ? null : decodeReorderCursor(binding, input.cursor);
      const windows = await readReorderWindows(client, input.tenantId, profiles);
      const span = spanOfWindows(windows) ?? spanOfWindows((await client.query<StoreWindowSpan>(UTC_WINDOW_SQL)).rows);
      if (span === null) throw new Error("reorder-suggestions: the window statement returned no row");
      const rows = profiles.length === 0 ? [] : await computeReorderRows(client, this.sales, {
              tenantId: input.tenantId,
              profiles,
              windows,
              targetCoverDays: input.targetCoverDays,
              after,
              limit: input.limit + 1,
            });
      const asOf = await client.query<{ as_of: Date }>("SELECT clock_timestamp() AS as_of");
      const page = rows.slice(0, input.limit);
      const last = page.at(-1);
      return {
        rows: page.map(toReorderSuggestion),
        nextCursor: rows.length > input.limit && last !== undefined ? encodeReorderCursor(binding, keysetOf(last)) : null,
        asOf: (asOf.rows[0]?.as_of ?? new Date()).toISOString(),
        targetCoverDays: input.targetCoverDays,
        window: span,
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
      };
    });
  }

  /** The live stores of the caller's scope (or `storeId` alone), checked before any figure is read. */
  private async scopedStores(client: PoolClient, input: ReorderInput): Promise<readonly DirectoryStoreProfile[]> {
    const scope = await callerStoreScope(client, this.memberships, input);
    if (input.storeId === null) return await this.stores.stockHoldingStoreProfiles(client, input.tenantId, scopeStoreIds(scope));
    if (!inStoreScope(scope, input.storeId)) throw new ReorderNotFoundError();
    const one = await this.stores.stockHoldingStoreProfiles(client, input.tenantId, [input.storeId]);
    if (one.length === 0) throw new ReorderNotFoundError();
    return one;
  }
}
