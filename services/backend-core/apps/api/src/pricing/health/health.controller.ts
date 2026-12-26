/**
 * PricingHealthController — RTV-20: `pricing/pricing-health.yaml` 1.1.0-draft.
 *
 *   GET /api/v1/stores/{store_id}/pricing-health           consoleGetStorePricingHealth
 *   GET /api/v1/stores/{store_id}/pricing-health/findings  consoleListStorePricingFindings
 *
 * Auth: the human cookie session only, then tenant context and role (default deny: the
 * non-disclosing 404), then the caller's Store scope.
 */
import { PRICING_SALE_FINDING_KINDS } from "@data-pulse-2/db/schema";
import { Controller, Get, Header, Param, Query, Req, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../../context";
import { NoQuerySchema } from "../offline-settings/offline-settings.dto";
import { parsePathId, sessionReader } from "../pricing-query";
import {
  PricingHealthService,
  type StorePricingFindingsPageBody,
  type StorePricingHealthBody,
} from "./health.service";

const ListFindingsQuerySchema = z
  .object({
    kind: z.enum(PRICING_SALE_FINDING_KINDS).optional(),
    device_id: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(512).optional(),
  })
  .strict();

type ListFindingsQuery = z.infer<typeof ListFindingsQuerySchema>;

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

  @Get("api/v1/stores/:store_id/pricing-health/findings")
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("cheapRead")
  async listFindings(
    @Req() request: TenantContextRequest,
    @Param("store_id") storeId: string,
    @Query(new ZodValidationPipe(ListFindingsQuerySchema)) query: ListFindingsQuery,
  ): Promise<StorePricingFindingsPageBody> {
    return this.service.listFindings(sessionReader(request), parsePathId(storeId, "store_id"), {
      kind: query.kind,
      deviceId: query.device_id,
      limit: query.limit,
      cursor: query.cursor,
    });
  }
}
