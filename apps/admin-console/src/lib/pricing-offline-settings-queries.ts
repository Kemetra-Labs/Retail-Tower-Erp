/**
 * RTV-20 B6: typed wrappers over the generated `apiClient` for the offline price settings
 * (`pricing/pricing-offline-settings.yaml` 1.0.0-draft): the tenant value and one store's override.
 * Every rule (who may read or change them, how an override is compared with the organization's
 * value) stays in Backend-Core. Same `{ status, data?, error?, retryAfter? }` shape as
 * `vat-setting-queries.ts`. No hand-rolled fetch.
 */
import { apiClient } from "@/generated/client";
import type { PricingOfflineSettingsSchema } from "@/generated/schema";
import { settled } from "@/lib/settled";

type Schemas = PricingOfflineSettingsSchema.components["schemas"];

export type OfflineValue = Schemas["PricingOfflineSettingsValue"];
export type TenantOfflineSettings = Schemas["TenantPricingOfflineSettings"];
export type StoreOfflineSettings = Schemas["StorePricingOfflineSettings"];
export type PublishTenantOfflineBody = Schemas["PublishTenantPricingOfflineSettingsRequest"];
export type PublishStoreOfflineBody = Schemas["PublishStorePricingOfflineSettingsOverrideRequest"];

/** GET /api/v1/tenants/{tenant_id}/pricing-offline-settings (owner / tenant_admin). */
export async function getTenantOfflineSettings(tenantId: string) {
  return settled(
    apiClient.GET("/api/v1/tenants/{tenant_id}/pricing-offline-settings", {
      params: { path: { tenant_id: tenantId } },
    }),
  );
}

/** POST .../pricing-offline-settings/revisions (owner / tenant_admin). Takes an idempotency key. */
export async function publishTenantOfflineSettings(
  tenantId: string,
  body: PublishTenantOfflineBody,
  idempotencyKey: string,
) {
  return settled(
    apiClient.POST("/api/v1/tenants/{tenant_id}/pricing-offline-settings/revisions", {
      params: { path: { tenant_id: tenantId }, header: { "Idempotency-Key": idempotencyKey } },
      body,
    }),
  );
}

/** GET /api/v1/stores/{store_id}/pricing-offline-settings (owner, tenant_admin, store_manager). */
export async function getStoreOfflineSettings(storeId: string) {
  return settled(
    apiClient.GET("/api/v1/stores/{store_id}/pricing-offline-settings", {
      params: { path: { store_id: storeId } },
    }),
  );
}

/** POST .../stores/{store_id}/pricing-offline-settings/revisions (owner only): `set` or `clear`. */
export async function publishStoreOfflineSettings(
  storeId: string,
  body: PublishStoreOfflineBody,
  idempotencyKey: string,
) {
  return settled(
    apiClient.POST("/api/v1/stores/{store_id}/pricing-offline-settings/revisions", {
      params: { path: { store_id: storeId }, header: { "Idempotency-Key": idempotencyKey } },
      body,
    }),
  );
}
