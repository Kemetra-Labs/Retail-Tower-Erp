/**
 * ErpnextWarehouseMapController — 014-CRUD (T031, T033).
 *
 * Tenant-admin store↔ERPNext-Warehouse mapping set/list/retire review surface
 * (packages/contracts/openapi/catalog/erpnext-warehouse-map.yaml). Authenticated
 * by the HUMAN Tenant-Admin cookie session (`cookieAuth` → `DashboardAuthGuard`),
 * NOT the 012 `connectorBearer` machine scheme nor the POS operator-identity device
 * scheme. `TenantContextGuard` publishes `request.context`; per-method
 * `RolesGuard` + `@Roles` gate writes (default denyAs: 404 — a wrong-role caller
 * cannot distinguish "exists but forbidden" from "absent", §II/§XII).
 *
 * Routes:
 *   GET  /api/v1/catalog/erpnext-warehouse-mappings            tenantAdminListErpnextWarehouseMappings
 *   POST /api/v1/catalog/erpnext-warehouse-mappings            tenantAdminSetErpnextWarehouseMapping
 *   POST /api/v1/catalog/erpnext-warehouse-mappings/:id/retire tenantAdminRetireErpnextWarehouseMapping
 *   GET  /api/v1/catalog/erpnext-transit-warehouse-mapping             tenantAdminGetErpnextTransitWarehouseMapping (RT-1574)
 *   POST /api/v1/catalog/erpnext-transit-warehouse-mapping             tenantAdminSetErpnextTransitWarehouseMapping (RT-1574)
 *   POST /api/v1/catalog/erpnext-transit-warehouse-mapping/:id/retire  tenantAdminRetireErpnextTransitWarehouseMapping (RT-1574)
 *
 * `tenant_id` + actor are resolved server-side from `request.context`, never
 * the body (§XII; strict Zod DTOs reject smuggled fields with 400). Every
 * response is the `toErpnextWarehouseMapping` projection (no raw DB entity,
 * §IV). Conflicts (409) carry `error.code = "conflict"`; absent / out-of-scope
 * ids are non-disclosing 404s. RTV-97: a store mapping is written only inside the caller's store
 * access, and the company's transit warehouse only with access to every store; else the same 404.
 * Happy-path audit subjects are emitted by the
 * `@Auditable` decorator + AuditEmitterInterceptor.
 */
import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { Auditable } from "../../audit/auditable.decorator";
import { DashboardAuthGuard } from "../../auth/dashboard-auth.guard";
import { Roles } from "../../auth/roles.decorator";
import { RolesGuard } from "../../auth/roles.guard";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { AllStoreAccessGuard, inStoreScope, resolveStoreScope, type StoreScope } from "../../context";
import { TenantContextGuard } from "../../context/tenant-context.guard";
import type { TenantContextRequest } from "../../context/types";
import {
  SetErpnextTransitWarehouseMappingRequestSchema,
  toErpnextTransitWarehouseMapping,
  type ErpnextTransitWarehouseMappingBody,
  type SetErpnextTransitWarehouseMappingRequestDto,
} from "./dto/erpnext-transit-warehouse-mapping.dto";
import {
  toErpnextWarehouseMapping,
  type ErpnextWarehouseMappingBody,
} from "./dto/erpnext-warehouse-mapping.dto";
import {
  SetErpnextWarehouseMappingRequestSchema,
  type SetErpnextWarehouseMappingRequestDto,
} from "./dto/set-request.dto";
import {
  VersionedMutationRequestSchema,
  type VersionedMutationRequestDto,
} from "./dto/versioned-mutation-request.dto";
import { ErpnextWarehouseMapService } from "./erpnext-warehouse-map.service";

@Controller()
@UseGuards(DashboardAuthGuard, TenantContextGuard)
export class ErpnextWarehouseMapController {
  constructor(private readonly service: ErpnextWarehouseMapService) {}

  private requireContext(request: TenantContextRequest): {
    tenantId: string;
    userId: string;
  } {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null || ctx.userId === null) {
      throw new UnauthorizedException("Unauthorized");
    }
    return { tenantId: ctx.tenantId, userId: ctx.userId };
  }

  /**
   * The stores whose mapping the caller may write. Both write routes are `owner` / `tenant_admin`,
   * whom the active store does not narrow (RT-51 D6).
   */
  private storeScope(request: TenantContextRequest): StoreScope {
    return resolveStoreScope({ ...request.context!, storeId: null });
  }

  /** GET — list the tenant's active mappings. */
  @Get("api/v1/catalog/erpnext-warehouse-mappings")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  async list(
    @Req() request: TenantContextRequest,
  ): Promise<{ items: ErpnextWarehouseMappingBody[] }> {
    const { tenantId } = this.requireContext(request);
    const rows = await this.service.list({ tenantId });
    return { items: rows.map(toErpnextWarehouseMapping) };
  }

  /** POST — set a manual mapping (purpose='stock' in v1). */
  @Post("api/v1/catalog/erpnext-warehouse-mappings")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("erpnext_warehouse_map.set")
  async set(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(SetErpnextWarehouseMappingRequestSchema))
    body: SetErpnextWarehouseMappingRequestDto,
  ): Promise<ErpnextWarehouseMappingBody> {
    const { tenantId, userId } = this.requireContext(request);
    if (!inStoreScope(this.storeScope(request), body.store_id)) {
      throw new NotFoundException("Not Found");
    }
    const result = await this.service.set({
      tenantId,
      storeId: body.store_id,
      erpnextWarehouseRef: body.erpnext_warehouse_ref,
      actorUserId: userId,
    });
    if (result.kind === "ok") {
      return toErpnextWarehouseMapping(result.row);
    }
    if (result.kind === "conflict") {
      throw new ConflictException({
        code: "conflict",
        message:
          "An active mapping already exists for this store (1:1, OQ-2).",
      });
    }
    if (result.kind === "warehouse_conflict") {
      throw new ConflictException({
        code: "conflict",
        message:
          "This ERPNext Warehouse is already mapped by an active mapping " +
          "(one store per Warehouse, RT-290 M-3).",
      });
    }
    // Non-disclosing 404 — absent OR cross-tenant store (§II/§XII).
    throw new NotFoundException("Not Found");
  }

  /**
   * POST :id/retire — retire a mapping (append-only soft-delete; optimistic
   * version). A re-point is this retire followed by a fresh set — never an
   * in-place identity rewrite (data-model §2).
   */
  @Post("api/v1/catalog/erpnext-warehouse-mappings/:id/retire")
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("erpnext_warehouse_map.retired")
  async retire(
    @Req() request: TenantContextRequest,
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(VersionedMutationRequestSchema))
    body: VersionedMutationRequestDto,
  ): Promise<ErpnextWarehouseMappingBody> {
    const { tenantId, userId } = this.requireContext(request);
    // Before the version check, so another store's mapping never answers 409.
    const scope = this.storeScope(request);
    if (scope.kind !== "tenant") {
      const storeId = await this.service.storeOf({ tenantId, id });
      if (storeId === null || !inStoreScope(scope, storeId)) {
        throw new NotFoundException("Not Found");
      }
    }
    const result = await this.service.retire({
      tenantId,
      id,
      version: body.version,
      actorUserId: userId,
    });
    if (result.kind === "ok") {
      return toErpnextWarehouseMapping(result.row);
    }
    if (result.kind === "conflict") {
      throw new ConflictException({
        code: "conflict",
        message:
          "Optimistic-concurrency conflict (stale version) or the mapping is " +
          "already retired (§III).",
      });
    }
    throw new NotFoundException("Not Found");
  }

  /** RT-1574: GET — the tenant's active transit warehouse mapping, or `mapping: null`. */
  @Get("api/v1/catalog/erpnext-transit-warehouse-mapping")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  async getTransit(
    @Req() request: TenantContextRequest,
  ): Promise<{ mapping: ErpnextTransitWarehouseMappingBody | null }> {
    const { tenantId } = this.requireContext(request);
    const row = await this.service.getTransit({ tenantId });
    return { mapping: row === null ? null : toErpnextTransitWarehouseMapping(row) };
  }

  /** RT-1574: POST — set the tenant's transit warehouse (no store; one active per tenant). */
  @Post("api/v1/catalog/erpnext-transit-warehouse-mapping")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard, AllStoreAccessGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("erpnext_warehouse_map.set")
  async setTransit(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(SetErpnextTransitWarehouseMappingRequestSchema))
    body: SetErpnextTransitWarehouseMappingRequestDto,
  ): Promise<ErpnextTransitWarehouseMappingBody> {
    const { tenantId, userId } = this.requireContext(request);
    const result = await this.service.setTransit({
      tenantId,
      erpnextWarehouseRef: body.erpnext_warehouse_ref,
      actorUserId: userId,
    });
    if (result.kind === "ok") {
      return toErpnextTransitWarehouseMapping(result.row);
    }
    throw new ConflictException({
      code: "conflict",
      message:
        result.kind === "warehouse_conflict"
          ? "This ERPNext Warehouse is already mapped by an active mapping (RT-433)."
          : "The tenant's transit warehouse is already mapped; retire it first (RT-1574).",
    });
  }

  /** RT-1574: POST :id/retire — retire the tenant's transit warehouse mapping (optimistic version). */
  @Post("api/v1/catalog/erpnext-transit-warehouse-mapping/:id/retire")
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard, AllStoreAccessGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("erpnext_warehouse_map.retired")
  async retireTransit(
    @Req() request: TenantContextRequest,
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(VersionedMutationRequestSchema))
    body: VersionedMutationRequestDto,
  ): Promise<ErpnextTransitWarehouseMappingBody> {
    const { tenantId } = this.requireContext(request);
    const result = await this.service.retireTransit({ tenantId, id, version: body.version });
    if (result.kind === "ok") {
      return toErpnextTransitWarehouseMapping(result.row);
    }
    if (result.kind === "conflict") {
      throw new ConflictException({
        code: "conflict",
        message: "Optimistic-concurrency conflict (stale version) or the mapping is already retired (§III).",
      });
    }
    throw new NotFoundException("Not Found");
  }
}
