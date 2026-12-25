/**
 * OfflineSettingsController — RTV-20: `pricing/pricing-offline-settings.yaml` 1.0.0-draft.
 *
 *   GET  /api/v1/tenants/{tenant_id}/pricing-offline-settings            consoleGetTenantPricingOfflineSettings
 *   POST /api/v1/tenants/{tenant_id}/pricing-offline-settings/revisions  consolePublishTenantPricingOfflineSettings
 *   GET  /api/v1/stores/{store_id}/pricing-offline-settings              consoleGetStorePricingOfflineSettings
 *   POST /api/v1/stores/{store_id}/pricing-offline-settings/revisions    consolePublishStorePricingOfflineSettingsOverride
 *
 * Auth: `SessionOnlyAdminGuard` (the human cookie session only; a write without a trusted `Origin`
 * is 403), `TenantContextGuard`, then `RolesGuard` (default deny: the non-disclosing 404). A Store
 * override has no expiry, so only the `owner` sets or clears one. A tenant on `legacy` pricing may
 * set these in advance, so there is no pricing-authority gate. The publishes write their own audit
 * row (the service), so no handler carries `@Auditable`.
 */
import { Body, Controller, Get, Header, Param, Post, Query, Req, UseGuards } from "@nestjs/common";

import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { AllStoreAccessGuard, TenantContextGuard, type TenantContextRequest } from "../../context";
import { Idempotent } from "../../idempotency";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { parsePathId, sessionReader, sessionWriter } from "../pricing-query";
import {
  NoQuerySchema,
  PublishStoreOverrideSchema,
  PublishTenantSettingsSchema,
  type PublishStoreOverride,
  type PublishTenantSettings,
} from "./offline-settings.dto";
import { OfflineSettingsService, settingsNotFound, type StoreSettingsBody, type TenantSettingsBody } from "./offline-settings.service";

const TENANT = "api/v1/tenants/:tenant_id/pricing-offline-settings";
const STORE = "api/v1/stores/:store_id/pricing-offline-settings";

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
export class OfflineSettingsController {
  constructor(private readonly service: OfflineSettingsService) {}

  @Get(TENANT)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("cheapRead")
  async tenantRead(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Query(new ZodValidationPipe(NoQuerySchema)) _query: unknown,
  ): Promise<TenantSettingsBody> {
    return this.service.tenantRead(ofSessionTenant(sessionReader(request), tenantId));
  }

  @Post(`${TENANT}/revisions`)
  @Roles("owner", "tenant_admin")
  // RTV-113: refused before the looser-than-tenant check, which names the company's Stores.
  @UseGuards(AllStoreAccessGuard)
  @Idempotent("required")
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("write")
  async tenantPublish(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Query(new ZodValidationPipe(NoQuerySchema)) _query: unknown,
    @Body(new ZodValidationPipe(PublishTenantSettingsSchema)) body: PublishTenantSettings,
  ): Promise<TenantSettingsBody> {
    return this.service.tenantPublish(ofSessionTenant(sessionWriter(request), tenantId), body);
  }

  @Get(STORE)
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("cheapRead")
  async storeRead(
    @Req() request: TenantContextRequest,
    @Param("store_id") storeId: string,
    @Query(new ZodValidationPipe(NoQuerySchema)) _query: unknown,
  ): Promise<StoreSettingsBody> {
    return this.service.storeRead(sessionReader(request), parsePathId(storeId, "store_id"));
  }

  @Post(`${STORE}/revisions`)
  @Roles("owner")
  @Idempotent("required")
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("write")
  async storePublish(
    @Req() request: TenantContextRequest,
    @Param("store_id") storeId: string,
    @Query(new ZodValidationPipe(NoQuerySchema)) _query: unknown,
    @Body(new ZodValidationPipe(PublishStoreOverrideSchema)) body: PublishStoreOverride,
  ): Promise<StoreSettingsBody> {
    return this.service.storePublish(sessionWriter(request), parsePathId(storeId, "store_id"), body);
  }
}

/** `input`, when `{tenant_id}` names the session's own tenant; any other tenant is the 404. */
function ofSessionTenant<T extends { readonly tenantId: string }>(input: T, tenantId: string): T {
  if (parsePathId(tenantId, "tenant_id") !== input.tenantId.toLowerCase()) throw settingsNotFound();
  return input;
}
