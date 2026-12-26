/**
 * RTV-165: whether a category is still named by an offer that can price a sale or become one: the current version of a
 * scheduled, active or paused offer, or the draft of an offer that is not ended or archived.
 */
import type { PoolClient } from "pg";

import { loadTenantOffers, stateOf } from "./offer-live";
import type { OfferDefinition } from "./offers.dto";
import { dbNow, lockTenantOffers } from "./offers.repository";

export async function offersNameCategory(client: PoolClient, tenantId: string, categoryId: string): Promise<boolean> {
  // The publishes' tenant lock: one in flight commits before this reads, a later one sees the category retired.
  await lockTenantOffers(client, tenantId);
  const loaded = await loadTenantOffers(client, tenantId, await dbNow(client));
  const id = categoryId.toLowerCase();
  const names = (definition: OfferDefinition | undefined): boolean =>
    [definition?.eligibility?.include, definition?.eligibility?.exclude].some((set) => set?.categoryIds?.includes(id) === true);
  return loaded.headers.some((header) => {
    const state = stateOf(loaded, header);
    if (header.endedAt !== null || state === "ended" || state === "archived") return false;
    return names(loaded.versions.get(header.id)?.definition) || names(header.draft?.definition);
  });
}
