/**
 * RTV-96 — which Price Change Sets a caller may work on (RT-131: a role never widens a membership).
 *
 * A caller with access to every store reaches every set. A caller whose membership names specific
 * stores reaches a set only when every target of its current items is one of those stores: an item
 * scoped to `stores`, or a Zone move, of their own stores alone. A Book or Zone item reaches stores
 * beyond them, so it is out of reach whatever its Zone holds today. Two sets need more than their
 * items:
 *   - a rollback also needs the set it rolls back in reach, because publishing it changes that set
 *     and `validate` regenerates its items from it;
 *   - a set with no items names no store, so only its author reaches it (the legacy import has none).
 * Out of reach is the 404 of an absent id, on reads and writes alike.
 */
import type { PoolClient } from "pg";

import { callerStoreScope, type MembershipRepository, scopeStoreIds } from "../../context";
import type { PricingReadInput } from "../pricing-query";
import type { PriceChangeItem } from "./price-change-sets.dto";
import { PriceChangeSetNotFoundError } from "./price-change-sets.projections";

/** The caller's stores (null: every store) and the caller, as `inReach` binds them. */
export type ChangeSetReach = readonly [storeIds: readonly string[] | null, userId: string | null];

export async function reachOf(client: PoolClient, memberships: MembershipRepository, input: PricingReadInput): Promise<ChangeSetReach> {
  return [scopeStoreIds(await callerStoreScope(client, memberships, input)), input.context.userId];
}

/**
 * SQL predicate: the `change_sets` row aliased `c` is in reach. `$stores` and `$user` are the
 * placeholders of a `ChangeSetReach`. An item it cannot read is out of reach (fail closed).
 */
export function inReach($stores: string, $user: string): string {
  const current = (setId: string): string =>
    `i.tenant_id = c.tenant_id AND i.change_set_id = ${setId}
       AND i.change_set_version = (SELECT max(l.change_set_version) FROM price_change_set_item_lists l
                                    WHERE l.tenant_id = i.tenant_id AND l.change_set_id = i.change_set_id)`;
  const within = `CASE WHEN i.op = 'move_store_zone' THEN (i.item ->> 'storeId')::uuid = ANY (${$stores}::uuid[])
                       WHEN i.item #>> '{scope,kind}' = 'stores'
                         THEN ARRAY(SELECT jsonb_array_elements_text(i.item #> '{scope,storeIds}')::uuid) <@ ${$stores}::uuid[]
                       ELSE false END`;
  const wider = (setId: string): string => `EXISTS (SELECT 1 FROM price_change_set_items i WHERE ${current(setId)} AND (${within}) IS NOT TRUE)`;
  return `(${$stores}::uuid[] IS NULL
           OR ((c.created_by_user_id = ${$user}::uuid OR EXISTS (SELECT 1 FROM price_change_set_items i WHERE ${current("c.id")}))
               AND NOT ${wider("c.id")} AND NOT ${wider("c.rolls_back_change_set_id")}))`;
}

/** The set is the tenant's and in reach, else the 404. A writer calls it after taking the set's row lock. */
export async function requireInReach(client: PoolClient, tenantId: string, id: string, reach: ChangeSetReach): Promise<void> {
  const r = await client.query(
    `SELECT 1 FROM change_sets c WHERE c.tenant_id = $1::uuid AND c.id = $2::uuid AND c.domain = 'pricing' AND ${inReach("$3", "$4")}`,
    [tenantId, id, ...reach],
  );
  if (r.rowCount === 0) throw new PriceChangeSetNotFoundError();
}

/** Every target of an item list about to be written is one of the caller's stores, else the 404. */
export function requireItemsInReach(items: readonly PriceChangeItem[], [storeIds]: ChangeSetReach): void {
  if (storeIds === null) return;
  const own = new Set(storeIds.map((s) => s.toLowerCase()));
  const within = items.every((item) => {
    if (item.op === "move_store_zone") return own.has(item.storeId.toLowerCase());
    return item.scope.kind === "stores" && item.scope.storeIds.every((s) => own.has(s.toLowerCase()));
  });
  if (!within) throw new PriceChangeSetNotFoundError();
}
