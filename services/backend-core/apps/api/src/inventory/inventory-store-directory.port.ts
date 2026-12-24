/**
 * RT-1597 — what inventory needs from the Stores module to enumerate a tenant's live stores, as an INVERTED port.
 *
 * Stores already imports inventory (`stores/deletion/store-deletion.facts.ts` reads open count sessions), so inventory
 * may not import the stores port directly (RT-1454 import cycle), and naming `stores` in inventory SQL would grow the
 * module-boundaries baseline. Inventory declares the interface and DI token here; Stores implements it
 * (`stores/inventory-store-directory.module.ts`, a `@Global()` module that only `app.module.ts` imports), so the SQL stays
 * in the module that owns the table. Same pattern as `STORE_PRICING_LIFECYCLE` (RT-1525), roles swapped.
 */
import type { PoolClient } from 'pg';

/** A store as the directory reports it. */
interface DirectoryStore {
  readonly id: string;
  /** Not deleted AND active (`deleted_at IS NULL AND is_active`). */
  readonly live: boolean;
}

/**
 * RT-1840: a stock-holding store (not deleted; a suspended one included) as the reorder suggestions read it: its name,
 * whether it is active, its IANA time zone (the store-local calendar of its business dates) and when it was created.
 */
export interface DirectoryStoreProfile {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly timezone: string;
  /** `created_at` in UTC with six fractional digits (`YYYY-MM-DDTHH:MM:SS.ffffffZ`), exact to the microsecond. */
  readonly createdAt: string;
}

/** RTV-44: what a stock count needs to know about its store's time zone. */
export interface DirectoryStoreZone {
  readonly name: string;
  readonly timezone: string;
  /** When the zone last changed; null = not since the column exists (0169). */
  readonly timezoneChangedAt: Date | null;
}

export interface InventoryStoreDirectory {
  /**
   * Every live store of `tenantId`, plus the stores in `named` that are the tenant's but not live (`live: false`).
   * A named id the tenant does not have is absent. Runs on the caller's client (RLS).
   */
  liveAndNamedStores(client: PoolClient, tenantId: string, named: readonly string[]): Promise<readonly DirectoryStore[]>;
  /**
   * RT-1446: every stock-holding store of `tenantId`, ascending by id: not deleted, suspended (`is_active = false`)
   * included, because a suspended store still holds stock and can drain offline sales. Runs on the caller's client (RLS).
   */
  stockHoldingStoreIds(client: PoolClient, tenantId: string): Promise<readonly string[]>;
  /**
   * RT-1840: the profile of every stock-holding store of `tenantId` (not deleted, suspended included), limited to
   * `storeIds` when that is not null (an empty list reads nothing: fail closed), ascending by id. Runs on the caller's
   * client (RLS).
   */
  stockHoldingStoreProfiles(
    client: PoolClient,
    tenantId: string,
    storeIds: readonly string[] | null,
  ): Promise<readonly DirectoryStoreProfile[]>;
  /**
   * RTV-44: the zone of one stock-holding store, its row locked `FOR SHARE` until the caller's transaction ends, so a
   * zone change waits. Null when the tenant has no such store. Runs on the caller's client (RLS).
   */
  lockStoreZone(client: PoolClient, tenantId: string, storeId: string): Promise<DirectoryStoreZone | null>;
}

export const INVENTORY_STORE_DIRECTORY = Symbol('INVENTORY_STORE_DIRECTORY');
