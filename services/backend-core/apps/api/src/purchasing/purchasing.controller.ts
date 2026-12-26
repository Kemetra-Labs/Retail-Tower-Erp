/**
 * PurchasingController — Jira RT-1691 (W10 I-10b): every operation of the RT-1690 contract
 * `console-purchasing.openapi.yaml` under `/api/v1/purchasing`.
 *
 *   GET   /suppliers                             consoleListSuppliers       owner, tenant_admin, store_manager  cheapRead
 *   POST  /suppliers                             consoleCreateSupplier      owner, tenant_admin                 write
 *   GET   /suppliers/{supplierId}                consoleGetSupplier         owner, tenant_admin, store_manager  cheapRead
 *   PATCH /suppliers/{supplierId}                consoleUpdateSupplier      owner, tenant_admin                 write
 *   GET   /stores/{storeId}/goods-receipts       consoleListGoodsReceipts   + store scope                       cheapRead
 *   POST  /stores/{storeId}/goods-receipts       consoleCreateGoodsReceipt  + store scope                       write
 *   GET   /goods-receipts/{receiptId}            consoleGetGoodsReceipt     + the receipt's store in scope      cheapRead
 *   GET   /supplier-invoices                     consoleListSupplierInvoices   owner, tenant_admin             cheapRead
 *   POST  /supplier-invoices                     consoleCreateSupplierInvoice  owner, tenant_admin             write
 *   GET   /supplier-invoices/{invoiceId}         consoleGetSupplierInvoice     owner, tenant_admin             cheapRead
 *   GET   /supplier-payments                     consoleListSupplierPayments   owner, tenant_admin             cheapRead
 *   POST  /supplier-payments                     consoleCreateSupplierPayment  owner, tenant_admin             write
 *   GET   /suppliers/{supplierId}/balance        consoleGetSupplierBalance             owner, tenant_admin     cheapRead
 *   GET   /supplier-balance-reading              consoleGetSupplierBalanceReading      owner, tenant_admin     cheapRead
 *   POST  /supplier-balance-reading              consoleRequestSupplierBalanceReading  owner, tenant_admin     write
 *   GET   /stores/{storeId}/supplier-returns     consoleListSupplierReturns    + store scope                   cheapRead
 *   POST  /stores/{storeId}/supplier-returns     consoleCreateSupplierReturn   + store scope                   write
 *   POST  /stores/{storeId}/supplier-return-requests  consoleRequestSupplierReturn  + store scope              write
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
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';

import { Roles, RolesGuard, SessionOnlyAdminGuard } from '../auth';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ConsoleRateLimit } from '../console-rate-limit';
import { TenantContextGuard, type TenantContextRequest } from '../context';
import type { SupplierBalanceReadingState } from '../erp-sync';
import { Idempotent, NO_SECOND_RUN } from '../idempotency';
import {
  BASE,
  BooleanQuery,
  GoodsLineSchema,
  IdParam,
  NonNegativeDecimal,
  Note,
  PageShape,
  PositiveDecimal,
  Uuid,
  sessionCaller,
} from './purchasing.http';
import { PurchasingService } from './purchasing.service';
import { SupplierBalanceService } from './supplier-balance.service';
import { SupplierInvoiceService } from './supplier-invoices.service';
import { SupplierPaymentService } from './supplier-payments.service';
import { SupplierReturnRequestsService, type SupplierReturnRequestResult } from './supplier-return-requests.service';
import { SupplierReturnService } from './supplier-returns.service';
import { boundedArray } from '../common/bounded-array';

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
    purchaseOrderId: Uuid.optional(),
    lines: boundedArray(200, z
      .array(GoodsLineSchema.extend({ orderLineRef: Uuid.optional(), acceptedExtraQuantity: PositiveDecimal.optional() }).strict())
      .min(1)
      .max(200)),
  })
  .strict();

const ListSuppliersQuery = z.object({ includeInactive: BooleanQuery.optional(), ...PageShape }).strict();
const ListReceiptsQuery = z
  .object({ supplierId: Uuid.optional(), billing: z.enum(['unbilled', 'billed']).optional(), ...PageShape })
  .strict();

/** Contract `CreateReceiptsInvoiceRequest` / `CreateDirectInvoiceRequest`: the head both bases share. */
const InvoiceHead = {
  supplierId: Uuid,
  supplierInvoiceNumber: z.string().min(1).max(140),
  invoiceDate: z.string().date(),
  dueDate: z.string().date(),
  vatApplies: z.boolean(),
  supplierTotal: NonNegativeDecimal,
  note: Note.optional(),
};

/** Contract `CreateSupplierInvoiceRequest` (discriminated by `basis`). */
const CreateInvoiceSchema = z.discriminatedUnion('basis', [
  z
    .object({
      basis: z.literal('receipts'),
      ...InvoiceHead,
      receiptIds: boundedArray(50, z
        .array(Uuid)
        .min(1)
        .max(50))
        .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, 'receiptIds must be unique'),
    })
    .strict(),
  z
    .object({
      basis: z.literal('direct'),
      ...InvoiceHead,
      storeId: Uuid,
      lines: boundedArray(200, z.array(GoodsLineSchema).min(1).max(200)),
    })
    .strict(),
]);

/** Contract `CreateSupplierPaymentRequest`. */
const CreatePaymentSchema = z
  .object({
    supplierId: Uuid,
    businessDate: z.string().date(),
    method: z.enum(['cash', 'bank_transfer']),
    storeId: Uuid.optional(),
    amount: PositiveDecimal,
    reference: z.string().max(140).optional(),
    allocations: boundedArray(50, z
      .array(z.object({ invoiceId: Uuid, amount: PositiveDecimal }).strict())
      .min(1)
      .max(50)),
    credits: boundedArray(50, z
      .array(z.object({ returnId: Uuid, amount: PositiveDecimal }).strict())
      .min(1)
      .max(50))
      .optional(),
    note: Note.optional(),
  })
  .strict();

/** Contract `CreateSupplierReturnRequest`. */
const CreateReturnSchema = z
  .object({
    receiptId: Uuid,
    businessDate: z.string().date(),
    reason: z.enum(['damaged', 'expired', 'wrong_item', 'excess', 'recall', 'other']),
    note: Note.optional(),
    lines: boundedArray(200, z
      .array(z.object({ receiptLineRef: Uuid, quantity: PositiveDecimal }).strict())
      .min(1)
      .max(200)),
  })
  .strict();
/** Contract `RequestSupplierReturnRequest`. */
const RequestReturnSchema = CreateReturnSchema.extend({ goodsLeft: z.boolean() }).strict();
const ListReturnsQuery = z.object({ ...PageShape }).strict();

const ListInvoicesQuery = z
  .object({ supplierId: Uuid.optional(), payment: z.enum(['unpaid', 'partly_paid', 'paid']).optional(), ...PageShape })
  .strict();
const ListPaymentsQuery = z.object({ supplierId: Uuid.optional(), ...PageShape }).strict();

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
export class PurchasingController {
  constructor(
    private readonly service: PurchasingService,
    private readonly invoices: SupplierInvoiceService,
    private readonly payments: SupplierPaymentService,
    private readonly returns: SupplierReturnService,
    private readonly balances: SupplierBalanceService,
    private readonly returnRequests: SupplierReturnRequestsService,
  ) {}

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
  @Idempotent('required', NO_SECOND_RUN)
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

  @Get(`${BASE}/supplier-invoices`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('cheapRead')
  async consoleListSupplierInvoices(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ListInvoicesQuery)) query: z.infer<typeof ListInvoicesQuery>,
  ): Promise<Record<string, unknown>> {
    return this.invoices.listInvoices(sessionCaller(request), {
      supplierId: query.supplierId ?? null,
      payment: query.payment ?? null,
      pageToken: query.pageToken ?? null,
      pageSize: query.pageSize ?? null,
    });
  }

  @Post(`${BASE}/supplier-invoices`)
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleCreateSupplierInvoice(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(CreateInvoiceSchema)) body: z.infer<typeof CreateInvoiceSchema>,
  ): Promise<Record<string, unknown>> {
    return this.invoices.createInvoice(sessionCaller(request), body);
  }

  @Get(`${BASE}/supplier-invoices/:invoiceId`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('cheapRead')
  async consoleGetSupplierInvoice(
    @Req() request: TenantContextRequest,
    @IdParam('invoiceId') invoiceId: string,
  ): Promise<Record<string, unknown>> {
    return this.invoices.getInvoice(sessionCaller(request), invoiceId);
  }

  @Get(`${BASE}/supplier-payments`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('cheapRead')
  async consoleListSupplierPayments(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ListPaymentsQuery)) query: z.infer<typeof ListPaymentsQuery>,
  ): Promise<Record<string, unknown>> {
    return this.payments.listPayments(sessionCaller(request), {
      supplierId: query.supplierId ?? null,
      pageToken: query.pageToken ?? null,
      pageSize: query.pageSize ?? null,
    });
  }

  @Post(`${BASE}/supplier-payments`)
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('write')
  @Idempotent('required', NO_SECOND_RUN)
  async consoleCreateSupplierPayment(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(CreatePaymentSchema)) body: z.infer<typeof CreatePaymentSchema>,
  ): Promise<Record<string, unknown>> {
    return this.payments.createPayment(sessionCaller(request), body);
  }

  @Get(`${BASE}/suppliers/:supplierId/balance`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('cheapRead')
  async consoleGetSupplierBalance(
    @Req() request: TenantContextRequest,
    @IdParam('supplierId') supplierId: string,
  ): Promise<Record<string, unknown>> {
    return this.balances.getBalance(sessionCaller(request), supplierId);
  }

  @Get(`${BASE}/supplier-balance-reading`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('cheapRead')
  async consoleGetSupplierBalanceReading(@Req() request: TenantContextRequest): Promise<SupplierBalanceReadingState> {
    return this.balances.getReading(sessionCaller(request));
  }

  @Post(`${BASE}/supplier-balance-reading`)
  @HttpCode(HttpStatus.ACCEPTED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleRequestSupplierBalanceReading(@Req() request: TenantContextRequest): Promise<SupplierBalanceReadingState> {
    return this.balances.requestReading(sessionCaller(request));
  }

  @Get(`${BASE}/stores/:storeId/supplier-returns`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleListSupplierReturns(
    @Req() request: TenantContextRequest,
    @IdParam('storeId') storeId: string,
    @Query(new ZodValidationPipe(ListReturnsQuery)) query: z.infer<typeof ListReturnsQuery>,
  ): Promise<Record<string, unknown>> {
    return this.returns.listReturns(sessionCaller(request), storeId, { pageToken: query.pageToken ?? null, pageSize: query.pageSize ?? null });
  }

  @Post(`${BASE}/stores/:storeId/supplier-returns`)
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('write')
  @Idempotent('required', NO_SECOND_RUN)
  async consoleCreateSupplierReturn(
    @Req() request: TenantContextRequest,
    @IdParam('storeId') storeId: string,
    @Body(new ZodValidationPipe(CreateReturnSchema)) body: z.infer<typeof CreateReturnSchema>,
  ): Promise<Record<string, unknown>> {
    return this.returnRequests.createReturn(sessionCaller(request), storeId, body);
  }

  /** RTV-46: the return is recorded at once when the tenant's limit allows it, and otherwise waits for a second person. */
  @Post(`${BASE}/stores/:storeId/supplier-return-requests`)
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('write')
  @Idempotent('required', NO_SECOND_RUN)
  async consoleRequestSupplierReturn(
    @Req() request: TenantContextRequest,
    @IdParam('storeId') storeId: string,
    @Body(new ZodValidationPipe(RequestReturnSchema)) body: z.infer<typeof RequestReturnSchema>,
  ): Promise<SupplierReturnRequestResult> {
    return this.returnRequests.create(sessionCaller(request), storeId, body);
  }
}
