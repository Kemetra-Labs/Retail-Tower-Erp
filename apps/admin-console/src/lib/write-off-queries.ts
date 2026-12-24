/**
 * RTV-30 data layer: typed wrappers over the generated `apiClient` for the Backend-Core write-off
 * operations of `inventory/inventory.yaml` (RTV-28). Every shape is a projection of the generated
 * schema; there are no hand-written contract types. The limit PUT is a whole-value replace, so it
 * carries no `Idempotency-Key`.
 */
import { apiClient } from "@/generated/client";
import type { InventorySchema } from "@/generated/schema";
import { settled } from "@/lib/settled";

type Schemas = InventorySchema.components["schemas"];

export type WriteOffLimitSetting = Schemas["WriteOffLimitSetting"];
export type WriteOffLimitValue = Schemas["WriteOffLimitValue"];
export type SetWriteOffLimitCommand = Schemas["SetWriteOffLimitCommand"];

const LIMIT = "/api/inventory/v1/settings/write-off-limit" as const;

/** GET .../settings/write-off-limit: the limit in effect (owner, tenant_admin, store_manager). */
export async function getWriteOffLimit(signal?: AbortSignal) {
  return settled(apiClient.GET(LIMIT, { signal }));
}

/** PUT .../settings/write-off-limit: the merchant's owner only. */
export async function setWriteOffLimit(command: SetWriteOffLimitCommand, signal?: AbortSignal) {
  return settled(apiClient.PUT(LIMIT, { body: command, signal }));
}
