/**
 * Write-off requests and the tenant's write-off limit: Jira RTV-28 (contract `inventory/inventory.yaml` 1.32.0-draft).
 *
 *   POST /api/inventory/v1/stores/{storeId}/write-off-requests                      -> createWriteOffRequest
 *   GET  /api/inventory/v1/write-off-requests                                       -> listWriteOffRequests
 *   GET  /api/inventory/v1/stores/{storeId}/write-off-requests/{requestId}          -> getWriteOffRequest
 *   POST /api/inventory/v1/stores/{storeId}/write-off-requests/{requestId}/approve  -> approveWriteOffRequest
 *   POST /api/inventory/v1/stores/{storeId}/write-off-requests/{requestId}/reject   -> rejectWriteOffRequest
 *   POST /api/inventory/v1/stores/{storeId}/write-off-requests/{requestId}/cancel   -> cancelWriteOffRequest
 *   GET  /api/inventory/v1/settings/write-off-limit                                 -> getWriteOffLimit
 *   PUT  /api/inventory/v1/settings/write-off-limit                                 -> setWriteOffLimit
 *
 * Auth: a HUMAN browser session only (`SessionOnlyAdminGuard`; every bearer is a 401), because an approval is one
 * person's own decision. `RolesGuard` admits owner, tenant_admin and store_manager (and a platform admin, who may record
 * and read). Who may approve and who may change the limit is decided by the services, from the person's own membership.
 * The store of the path is authorized object-level: a store outside the caller's scope is a non-disclosing 404. Bodies
 * are strict Zod DTOs: tenant, store and actor never come from them. The services write the audit rows.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { INVENTORY_STATUSES } from '@data-pulse-2/db';
import { z } from 'zod';

import { Roles, RolesGuard, SessionOnlyAdminGuard } from '../../auth';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ConsoleRateLimit } from '../../console-rate-limit';
import { resolveStoreScope, TenantContextGuard, type ResolvedContext, type TenantContextRequest } from '../../context';
import { Idempotent } from '../../idempotency';
import { authorizeInventoryStore } from '../inventory.controller';
import { WriteOffLimitSettingService, type WriteOffLimitSettingBody } from './write-off-limit-setting.service';
import type { WriteOffRequestBody } from './write-off-request.projection';
import { REQUEST_STATES } from './write-off-request.store';
import { WriteOffRequestsService, type RequestCaller, type WriteOffRequestListBody } from './write-off-requests.service';

const UuidSchema = z.string().uuid();
const ReasonSchema = z.string().trim().min(1).max(500);

/** Contract `CreateWriteOffRequestCommand`. */
const CreateSchema = z
  .object({
    note: z.string().max(500).nullable().optional(),
    replacesRequestId: UuidSchema.nullable().optional(),
    lines: z
      .array(
        z
          .object({
            kind: z.enum(['event', 'counted_shortage']).default('event'),
            tenantProductRef: UuidSchema.nullable(),
            quantity: z.string().regex(/^\d{1,15}(\.\d{1,4})?$/, 'quantity must be an unsigned numeric(19,4) decimal string'),
            stockingUnit: z.string().trim().min(1).max(32),
            reason: ReasonSchema,
            occurredAt: z.string().datetime({ offset: true }),
            stockLocationId: UuidSchema.optional(),
            inventoryStatus: z.enum(INVENTORY_STATUSES).optional(),
            trackingIdentityId: UuidSchema.nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

/** Contract `ApproveWriteOffRequestCommand`. */
const ApproveSchema = z.object({ confirmedOverlapIds: z.array(UuidSchema).max(1000).default([]) }).strict();
/** Contract `RejectWriteOffRequestCommand`. */
const RejectSchema = z.object({ reason: ReasonSchema }).strict();
/** Contract `CancelWriteOffRequestCommand`. */
const CancelSchema = z.object({ reason: ReasonSchema.nullable().optional() }).strict();

/** Contract `SetWriteOffLimitCommand`: `none` is its own choice, never a missing amount. */
const SetLimitSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('none'), reason: ReasonSchema }).strict(),
  z
    .object({
      mode: z.literal('limit'),
      limitAmount: z.string().regex(/^\d{1,15}(\.\d{1,4})?$/, 'limitAmount must be an unsigned decimal string'),
      reason: ReasonSchema,
    })
    .strict(),
]);

const StateSchema = z.enum(REQUEST_STATES).default('pending');
const FlagSchema = z.enum(['true', 'false']).default('false');
const CursorSchema = z.string().min(1).max(1024).optional();
const LimitSchema = z.coerce.number().int().min(1).max(100).default(50);

const StoreId = (): ParameterDecorator => Param('storeId', new ZodValidationPipe(UuidSchema));
const RequestId = (): ParameterDecorator => Param('requestId', new ZodValidationPipe(UuidSchema));

const ROLES = ['owner', 'tenant_admin', 'store_manager'] as const;
const BASE = 'api/inventory/v1/stores/:storeId/write-off-requests';
const LIMIT = 'api/inventory/v1/settings/write-off-limit';

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
export class WriteOffApprovalsController {
  constructor(
    private readonly requests: WriteOffRequestsService,
    private readonly limits: WriteOffLimitSettingService,
  ) {}

  @Post(BASE)
  @HttpCode(HttpStatus.CREATED)
  @Roles(...ROLES, { denyAs: 403 })
  @Idempotent('required')
  async createWriteOffRequest(
    @Req() request: TenantContextRequest,
    @StoreId() storeId: string,
    @Body(new ZodValidationPipe(CreateSchema)) body: z.infer<typeof CreateSchema>,
  ): Promise<WriteOffRequestBody> {
    return await this.requests.create(atStore(request, storeId), {
      storeId,
      note: body.note ?? null,
      replacesRequestId: body.replacesRequestId ?? null,
      lines: body.lines.map((line) => ({
        ...line,
        stockLocationId: line.stockLocationId ?? null,
        inventoryStatus: line.inventoryStatus ?? null,
        trackingIdentityId: line.trackingIdentityId ?? null,
      })),
    });
  }

  @Get('api/inventory/v1/write-off-requests')
  @Roles(...ROLES, { denyAs: 403 })
  @ConsoleRateLimit('expensiveRead')
  async listWriteOffRequests(
    @Req() request: TenantContextRequest,
    @Query('storeId', new ZodValidationPipe(UuidSchema.optional())) storeId: string | undefined,
    @Query('state', new ZodValidationPipe(StateSchema)) state: z.infer<typeof StateSchema>,
    @Query('canApprove', new ZodValidationPipe(FlagSchema)) canApprove: z.infer<typeof FlagSchema>,
    @Query('cursor', new ZodValidationPipe(CursorSchema)) cursor: string | undefined,
    @Query('limit', new ZodValidationPipe(LimitSchema)) limit: number,
  ): Promise<WriteOffRequestListBody> {
    const caller = storeId === undefined ? callerOf(request) : atStore(request, storeId);
    return await this.requests.list(caller, {
      storeId: storeId ?? null,
      state,
      canApprove: canApprove === 'true',
      cursor: cursor ?? null,
      limit,
    });
  }

  @Get(`${BASE}/:requestId`)
  @Roles(...ROLES, { denyAs: 403 })
  async getWriteOffRequest(
    @Req() request: TenantContextRequest,
    @StoreId() storeId: string,
    @RequestId() requestId: string,
  ): Promise<WriteOffRequestBody> {
    return await this.requests.get(atStore(request, storeId), storeId, requestId);
  }

  @Post(`${BASE}/:requestId/approve`)
  @HttpCode(HttpStatus.OK)
  @Roles(...ROLES, { denyAs: 403 })
  @Idempotent('required')
  async approveWriteOffRequest(
    @Req() request: TenantContextRequest,
    @StoreId() storeId: string,
    @RequestId() requestId: string,
    @Body(new ZodValidationPipe(ApproveSchema)) body: z.infer<typeof ApproveSchema>,
  ): Promise<WriteOffRequestBody> {
    return await this.requests.approve(atStore(request, storeId), storeId, requestId, body.confirmedOverlapIds);
  }

  @Post(`${BASE}/:requestId/reject`)
  @HttpCode(HttpStatus.OK)
  @Roles(...ROLES, { denyAs: 403 })
  @Idempotent('required')
  async rejectWriteOffRequest(
    @Req() request: TenantContextRequest,
    @StoreId() storeId: string,
    @RequestId() requestId: string,
    @Body(new ZodValidationPipe(RejectSchema)) body: z.infer<typeof RejectSchema>,
  ): Promise<WriteOffRequestBody> {
    return await this.requests.reject(atStore(request, storeId), storeId, requestId, body.reason);
  }

  @Post(`${BASE}/:requestId/cancel`)
  @HttpCode(HttpStatus.OK)
  @Roles(...ROLES, { denyAs: 403 })
  @Idempotent('required')
  async cancelWriteOffRequest(
    @Req() request: TenantContextRequest,
    @StoreId() storeId: string,
    @RequestId() requestId: string,
    @Body(new ZodValidationPipe(CancelSchema)) body: z.infer<typeof CancelSchema>,
  ): Promise<WriteOffRequestBody> {
    return await this.requests.cancel(atStore(request, storeId), storeId, requestId, body.reason ?? null);
  }

  @Get(LIMIT)
  @Roles(...ROLES, { denyAs: 403 })
  async getWriteOffLimit(@Req() request: TenantContextRequest): Promise<WriteOffLimitSettingBody> {
    return await this.limits.get(callerOf(request).tenantId);
  }

  /** Owner only, by the caller's own membership: `RolesGuard` alone would admit a platform admin. */
  @Put(LIMIT)
  @Roles(...ROLES, { denyAs: 403 })
  async setWriteOffLimit(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(SetLimitSchema)) body: z.infer<typeof SetLimitSchema>,
  ): Promise<WriteOffLimitSettingBody> {
    return await this.limits.set(callerOf(request), body);
  }
}

function contextOf(request: TenantContextRequest): ResolvedContext & { readonly tenantId: string; readonly userId: string } {
  const ctx = request.context;
  if (!ctx?.tenantId || !ctx.userId) throw new UnauthorizedException('Unauthorized');
  return { ...ctx, tenantId: ctx.tenantId, userId: ctx.userId };
}

function callerOf(request: TenantContextRequest): RequestCaller {
  const ctx = contextOf(request);
  const scope = resolveStoreScope(ctx);
  return { tenantId: ctx.tenantId, userId: ctx.userId, storeIds: scope.kind === 'tenant' ? null : scope.storeIds };
}

/** The caller, once the store of the path is known to be in their scope. */
function atStore(request: TenantContextRequest, storeId: string): RequestCaller {
  authorizeInventoryStore(contextOf(request), storeId);
  return callerOf(request);
}
