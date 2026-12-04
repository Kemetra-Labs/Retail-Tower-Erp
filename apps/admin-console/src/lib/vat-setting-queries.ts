/**
 * RT-1694 data layer: typed wrappers over the generated `apiClient` for the
 * tenant's VAT registration switch (`tenant-vat-setting.openapi.yaml`
 * 1.0.0-draft):
 *
 *   - `consoleGetTenantVatSetting`: the value in force, the latest revision
 *     (actor, time, reason), the concurrency token and the apply status on the
 *     ERP site. Roles owner / tenant_admin; anyone else gets the
 *     non-disclosing 404.
 *   - `consolePublishTenantVatSetting`: owner only (a tenant_admin gets
 *     403 `owner_required`). `x-idempotency: required`, so it takes the key.
 *
 * Every rule (who may change it, what it does on the ERP site) stays in
 * Backend-Core. Same `{ status, data?, error?, retryAfter? }` shape as
 * `tracked-selling-queries.ts`. No hand-rolled fetch.
 */
import { apiClient } from "@/generated/client";
import type { TenantVatSettingSchema } from "@/generated/schema";
import { classifyRateLimit } from "@/lib/rate-limit";

type Schemas = TenantVatSettingSchema.components["schemas"];

export type TenantVatSetting = Schemas["TenantVatSetting"];
export type TenantVatSettingRevision = Schemas["TenantVatSettingRevision"];
export type VatApply = Schemas["VatApply"];
export type VatApplyStatus = Schemas["VatApplyStatus"];
export type PublishTenantVatSettingBody = Schemas["PublishTenantVatSettingRequest"];

async function settled<D, E>(call: Promise<{ data?: D; error?: E; response: Response }>) {
  const { data, error, response } = await call;
  const status = response.status;
  const retryAfter = response.headers.get("Retry-After");
  return {
    status,
    data,
    error,
    retryAfter: classifyRateLimit({ status, retryAfter })?.retryAfterSeconds,
  };
}

/** GET /api/v1/tenants/{tenant_id}/vat-setting (owner / tenant_admin). */
export async function consoleGetTenantVatSetting(tenantId: string) {
  return settled(
    apiClient.GET("/api/v1/tenants/{tenant_id}/vat-setting", {
      params: { path: { tenant_id: tenantId } },
    }),
  );
}

/** POST /api/v1/tenants/{tenant_id}/vat-setting/revisions (owner only). `x-idempotency: required`. */
export async function consolePublishTenantVatSetting(
  tenantId: string,
  body: PublishTenantVatSettingBody,
  idempotencyKey: string,
) {
  return settled(
    apiClient.POST("/api/v1/tenants/{tenant_id}/vat-setting/revisions", {
      params: { path: { tenant_id: tenantId }, header: { "Idempotency-Key": idempotencyKey } },
      body,
    }),
  );
}
