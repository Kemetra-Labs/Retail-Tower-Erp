/**
 * PricingHealthController — RTV-20: `pricing/pricing-health.yaml` 1.0.0-draft.
 *
 *   GET /api/v1/stores/{store_id}/pricing-health   consoleGetStorePricingHealth
 *
 * Auth: the human cookie session only, then tenant context and role (default deny: the
 * non-disclosing 404), then the caller's Store scope.
 */
import { Controller, Get, Header, Param, Query, Req, UseGuards } from "@nestjs/common";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../../context";
import { NoQuerySchema } from "../offline-settings/offline-settings.dto";
import { parsePathId, sessionReader } from "../pricing-query";
import { PricingHealthService, type StorePricingHealthBody } from "./health.service";

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
export class PricingHealthController {
  constructor(private readonly service: PricingHealthService) {}

  @Get("api/v1/stores/:store_id/pricing-health")
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("cheapRead")
  async storeHealth(
    @Req() request: TenantContextRequest,
    @Param("store_id") storeId: string,
    @Query(new ZodValidationPipe(NoQuerySchema)) _query: unknown,
  ): Promise<StorePricingHealthBody> {
    return this.service.read(sessionReader(request), parsePathId(storeId, "store_id"));
  }
}
