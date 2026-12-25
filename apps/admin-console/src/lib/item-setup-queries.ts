/**
 * RTV-147 data layer: the generated client's calls of `console-item-setup.openapi.yaml`, which gives
 * products their ERPNext Items. Owner and tenant admin with access to every store; anyone else is
 * the API's non-disclosing 404. `platformSetItemCreationApproval` is a platform admin's only.
 *
 * Every call goes to Backend-Core; nothing reaches ERPNext or the Connector. A write is sent once:
 * no wrapper retries, and a request that never got an answer rejects (an unknown outcome).
 */
import { apiClient } from "@/generated/client";
import type { ConsoleItemSetupSchema } from "@/generated/schema";
import { withRetryAfter } from "@/lib/mapping-result";

type Schemas = ConsoleItemSetupSchema.components["schemas"];

export type ItemSetup = Schemas["ItemSetup"];
export type ItemSetupMode = Schemas["ItemSetupMode"];
export type ItemSetupStatus = Schemas["ItemSetupStatus"];
export type ItemSetupProduct = Schemas["ItemSetupProduct"];
export type NeedsDecisionReason = Schemas["NeedsDecisionReason"];
export type FoundItem = Schemas["FoundItem"];

const at = (tenantId: string) => ({ path: { tenant_id: tenantId } });

/** GET /api/v1/tenants/{tenant_id}/item-setup */
export async function consoleGetItemSetup(tenantId: string) {
  const { data, error, response } = await apiClient.GET("/api/v1/tenants/{tenant_id}/item-setup", {
    params: at(tenantId),
  });
  return withRetryAfter(response.status, data, error, response);
}

/** PUT /api/v1/tenants/{tenant_id}/item-setup/mode: off, or checking only. */
export async function consoleSetItemSetupMode(tenantId: string, mode: "off" | "check") {
  const { data, error, response } = await apiClient.PUT(
    "/api/v1/tenants/{tenant_id}/item-setup/mode",
    { params: at(tenantId), body: { mode } },
  );
  return withRetryAfter(response.status, data, error, response);
}

export interface ItemSetupListQuery {
  status?: ItemSetupStatus;
  /** Only with `status: "needs_decision"`. */
  reason?: NeedsDecisionReason;
  cursor?: string;
}

/** GET /api/v1/tenants/{tenant_id}/item-setup/products (keyset paging, 50 a page). */
export async function consoleListItemSetupProducts(tenantId: string, query: ItemSetupListQuery) {
  const { data, error, response } = await apiClient.GET(
    "/api/v1/tenants/{tenant_id}/item-setup/products",
    { params: { ...at(tenantId), query } },
  );
  return withRetryAfter(response.status, data, error, response);
}

/** POST .../item-setup/products/ask-again: 204, so a success carries `true`. */
export async function consoleAskItemSetupAgain(tenantId: string, productIds: string[]) {
  const { error, response } = await apiClient.POST(
    "/api/v1/tenants/{tenant_id}/item-setup/products/ask-again",
    { params: at(tenantId), body: { productIds } },
  );
  return withRetryAfter(response.status, response.ok ? true : undefined, error, response);
}

/** PUT .../item-setup/products/unit: 204, so a success carries `true`. */
export async function consoleChooseItemSetupUnit(
  tenantId: string,
  productIds: string[],
  unit: string,
) {
  const { error, response } = await apiClient.PUT(
    "/api/v1/tenants/{tenant_id}/item-setup/products/unit",
    { params: at(tenantId), body: { productIds, unit } },
  );
  return withRetryAfter(response.status, response.ok ? true : undefined, error, response);
}

/** PUT /api/v1/platform/tenants/{tenant_id}/item-setup/creation-approval: approve creating Items. */
export async function platformApproveItemCreation(tenantId: string) {
  const { data, error, response } = await apiClient.PUT(
    "/api/v1/platform/tenants/{tenant_id}/item-setup/creation-approval",
    { params: at(tenantId), body: { approved: true } },
  );
  return withRetryAfter(response.status, data, error, response);
}
