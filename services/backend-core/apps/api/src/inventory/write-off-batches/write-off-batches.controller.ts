/**
 * The batches a write-off can name: Jira RTV-71.
 *
 *   GET /api/inventory/v1/stores/{storeId}/products/{productId}/write-off-batches -> listWriteOffBatches
 *
 * The same people as recording a write-off: a HUMAN browser session only (every bearer is a 401), owner, tenant_admin
 * or store_manager (and a platform admin, who may record and read). The service authorizes the store of the path: one
 * outside the caller's scope is a non-disclosing 404.
 */
import { Controller, Get, Param, Query, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { z } from 'zod';

import { Roles, RolesGuard, SessionOnlyAdminGuard } from '../../auth';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ConsoleRateLimit } from '../../console-rate-limit';
import { TenantContextGuard, type TenantContextRequest } from '../../context';
import { WriteOffBatchesService, type WriteOffBatchListBody } from './write-off-batches.service';

const UuidSchema = z.string().uuid();
const CursorSchema = z.string().min(1).max(1024).optional();
const LimitSchema = z.coerce.number().int().min(1).max(200).default(50);

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
export class WriteOffBatchesController {
  constructor(private readonly batches: WriteOffBatchesService) {}

  @Get('api/inventory/v1/stores/:storeId/products/:productId/write-off-batches')
  @Roles('owner', 'tenant_admin', 'store_manager', { denyAs: 403 })
  @ConsoleRateLimit('expensiveRead')
  async listWriteOffBatches(
    @Req() request: TenantContextRequest,
    @Param('storeId', new ZodValidationPipe(UuidSchema)) storeId: string,
    @Param('productId', new ZodValidationPipe(UuidSchema)) productId: string,
    @Query('limit', new ZodValidationPipe(LimitSchema)) limit: number,
    @Query('cursor', new ZodValidationPipe(CursorSchema)) cursor: string | undefined,
  ): Promise<WriteOffBatchListBody> {
    const context = request.context;
    if (!context?.tenantId) throw new UnauthorizedException('Unauthorized');
    return await this.batches.list({
      tenantId: context.tenantId,
      context,
      storeId,
      productId,
      limit,
      cursor: cursor ?? null,
    });
  }
}
