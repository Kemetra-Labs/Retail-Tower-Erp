/**
 * PurchasingController — Jira RT-1691 (W10 I-10b): the suppliers and goods-receipt operations of the RT-1690 contract
 * `console-purchasing.openapi.yaml` under `/api/v1/purchasing`.
 *
 *   GET   /suppliers                             consoleListSuppliers       owner, tenant_admin, store_manager  cheapRead
 *   POST  /suppliers                             consoleCreateSupplier      owner, tenant_admin                 write
 *   GET   /suppliers/{supplierId}                consoleGetSupplier         owner, tenant_admin, store_manager  cheapRead
 *   PATCH /suppliers/{supplierId}                consoleUpdateSupplier      owner, tenant_admin                 write
 *   GET   /stores/{storeId}/goods-receipts       consoleListGoodsReceipts   + store scope                       cheapRead
 *   POST  /stores/{storeId}/goods-receipts       consoleCreateGoodsReceipt  + store scope                       write
 *   GET   /goods-receipts/{receiptId}            consoleGetGoodsReceipt     + the receipt's store in scope      cheapRead
 *
 * Guards, in order: the human cookie session (any bearer is 401), the tenant context, the role (any other role is the
 * non-disclosing 404, the `RolesGuard` default; a session platform admin decides as owner, RT-1470). The service adds
 * the store-scope gate. The guards run before the idempotency interceptor, so a refusal claims no key. Every command
 * is `@Idempotent('required')`. Bodies and queries are strict Zod schemas; tenant and actor come from the session.
 */
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';

import { Roles, RolesGuard, SessionOnlyAdminGuard } from '../auth';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ConsoleRateLimit } from '../console-rate-limit';
import { TenantContextGuard, type TenantContextRequest } from '../context';
import { Idempotent } from '../idempotency';
import { PurchasingService, type PurchasingCaller } from './purchasing.service';

const Uuid = z.string().uuid();
const Decimal = /^[0-9]{1,13}(\.[0-9]{1,6})?$/;
const PositiveDecimal = /^(?!0+(?:\.0+)?$)[0-9]{1,13}(\.[0-9]{1,6})?$/;
const Note = z.string().max(500);

/** Contract `SupplierFields`. */
const SupplierFieldShape = {
  name: z.string().min(1).max(140),
  taxRegistrationNumber: z.string().regex(/^[0-9]{9}$/).nullable(),
  phone: z.string().min(1).max(32).nullable(),
  defaultPaymentTermsDays: z.number().int().min(0).max(365).nullable(),
  note: Note,
};

const CreateSupplierSchema = z
  .object({
    name: SupplierFieldShape.name,
    taxRegistrationNumber: SupplierFieldShape.taxRegistrationNumber.optional(),
    phone: SupplierFieldShape.phone.optional(),
    defaultPaymentTermsDays: SupplierFieldShape.defaultPaymentTermsDays.optional(),
    note: SupplierFieldShape.note.optional(),
  })
  .strict();

const UpdateSupplierSchema = z
  .object({
    version: z.number().int().min(1),
    active: z.boolean().optional(),
    name: SupplierFieldShape.name.optional(),
    taxRegistrationNumber: SupplierFieldShape.taxRegistrationNumber.optional(),
    phone: SupplierFieldShape.phone.optional(),
    defaultPaymentTermsDays: SupplierFieldShape.defaultPaymentTermsDays.optional(),
    note: SupplierFieldShape.note.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length >= 2, 'at least one field besides version is required');

/** Contract `CreateGoodsReceiptRequest`. */
const CreateReceiptSchema = z
  .object({
    supplierId: Uuid,
    businessDate: z.string().date(),
    supplierDeliveryNote: z.string().max(140).optional(),
    note: Note.optional(),
    lines: z
      .array(
        z
          .object({
            tenantProductRef: Uuid,
            quantity: z.string().regex(PositiveDecimal),
            stockingUnit: z.string().min(1).max(32),
            unitCost: z.string().regex(Decimal),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

const PageShape = {
  pageToken: z.string().min(1).max(512).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
};
const BooleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

const ListSuppliersQuery = z.object({ includeInactive: BooleanQuery.optional(), ...PageShape }).strict();
const ListReceiptsQuery = z
  .object({ supplierId: Uuid.optional(), billing: z.enum(['unbilled', 'billed']).optional(), ...PageShape })
  .strict();

const IdParam = (name: string): ParameterDecorator => Param(name, new ZodValidationPipe(Uuid));

const BASE = 'api/v1/purchasing';

/** The session's tenant and actor; a request without both is 401 (the guards normally refuse it first). */
function sessionCaller(request: TenantContextRequest): PurchasingCaller {
  const context = request.context;
  const tenantId = context?.tenantId ?? null;
  const userId = context?.userId ?? null;
  if (context === undefined || tenantId === null || userId === null) throw new UnauthorizedException('Unauthorized');
  const requestId = (request as { requestId?: unknown }).requestId;
  return { tenantId, userId, context, requestId: typeof requestId === 'string' ? requestId : null };
}

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
export class PurchasingController {
  constructor(private readonly service: PurchasingService) {}

  @Get(`${BASE}/suppliers`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleListSuppliers(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ListSuppliersQuery)) query: z.infer<typeof ListSuppliersQuery>,
  ): Promise<Record<string, unknown>> {
    return this.service.listSuppliers(sessionCaller(request), {
      includeInactive: query.includeInactive ?? false,
      pageToken: query.pageToken ?? null,
      pageSize: query.pageSize ?? null,
    });
  }

  @Post(`${BASE}/suppliers`)
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleCreateSupplier(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(CreateSupplierSchema)) body: z.infer<typeof CreateSupplierSchema>,
  ): Promise<Record<string, unknown>> {
    return this.service.createSupplier(sessionCaller(request), body);
  }

  @Get(`${BASE}/suppliers/:supplierId`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleGetSupplier(
    @Req() request: TenantContextRequest,
    @IdParam('supplierId') supplierId: string,
  ): Promise<Record<string, unknown>> {
    return this.service.getSupplier(sessionCaller(request), supplierId);
  }

  @Patch(`${BASE}/suppliers/:supplierId`)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleUpdateSupplier(
    @Req() request: TenantContextRequest,
    @IdParam('supplierId') supplierId: string,
    @Body(new ZodValidationPipe(UpdateSupplierSchema)) body: z.infer<typeof UpdateSupplierSchema>,
  ): Promise<Record<string, unknown>> {
    return this.service.updateSupplier(sessionCaller(request), supplierId, body);
  }

  @Get(`${BASE}/stores/:storeId/goods-receipts`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleListGoodsReceipts(
    @Req() request: TenantContextRequest,
    @IdParam('storeId') storeId: string,
    @Query(new ZodValidationPipe(ListReceiptsQuery)) query: z.infer<typeof ListReceiptsQuery>,
  ): Promise<Record<string, unknown>> {
    return this.service.listReceipts(sessionCaller(request), storeId, {
      supplierId: query.supplierId ?? null,
      billing: query.billing ?? null,
      pageToken: query.pageToken ?? null,
      pageSize: query.pageSize ?? null,
    });
  }

  @Post(`${BASE}/stores/:storeId/goods-receipts`)
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleCreateGoodsReceipt(
    @Req() request: TenantContextRequest,
    @IdParam('storeId') storeId: string,
    @Body(new ZodValidationPipe(CreateReceiptSchema)) body: z.infer<typeof CreateReceiptSchema>,
  ): Promise<Record<string, unknown>> {
    return this.service.createReceipt(sessionCaller(request), storeId, body);
  }

  @Get(`${BASE}/goods-receipts/:receiptId`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleGetGoodsReceipt(
    @Req() request: TenantContextRequest,
    @IdParam('receiptId') receiptId: string,
  ): Promise<Record<string, unknown>> {
    return this.service.getReceipt(sessionCaller(request), receiptId);
  }
}
