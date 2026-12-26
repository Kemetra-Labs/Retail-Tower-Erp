/**
 * PurchaseOrderController — Jira RTV-59: the purchase order operations of `console-purchasing.openapi.yaml` 1.2 under
 * `/api/v1/purchasing`. Guards, idempotency and strict bodies as in `purchasing.controller.ts`.
 *
 *   GET   /stores/{storeId}/purchase-orders    consoleListPurchaseOrders        + store scope                  cheapRead
 *   POST  /stores/{storeId}/purchase-orders    consoleCreatePurchaseOrder       + store scope                  write
 *   GET   /purchase-orders/{orderId}           consoleGetPurchaseOrder          + the order's store in scope   cheapRead
 *   POST  /purchase-orders/{orderId}/cancel    consoleCancelPurchaseOrder       + the order's store in scope   write
 *   POST  /purchase-orders/{orderId}/close     consoleClosePurchaseOrder        + the order's store in scope   write
 *   GET   /settings/purchase-orders            consoleGetPurchaseOrdersSetting  a store_manager: on or off     cheapRead
 *   PUT   /settings/purchase-orders            consoleSetPurchaseOrdersSetting  owner, tenant_admin            write
 *
 * The PUT sets the whole value, so it is idempotent by nature and takes no Idempotency-Key.
 */
import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';

import { Roles, RolesGuard, SessionOnlyAdminGuard } from '../auth';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ConsoleRateLimit } from '../console-rate-limit';
import { TenantContextGuard, type TenantContextRequest } from '../context';
import { Idempotent } from '../idempotency';
import { PurchaseOrderService } from './purchase-orders.service';
import { BASE, GoodsLineSchema, IdParam, PageShape, Uuid, sessionCaller } from './purchasing.http';
import { boundedArray } from '../common/bounded-array';

/** Contract `CreatePurchaseOrderRequest`. */
const CreateOrderSchema = z
  .object({
    supplierId: Uuid,
    orderDate: z.string().date(),
    expectedDate: z.string().date().optional(),
    lines: boundedArray(200, z.array(GoodsLineSchema).min(1).max(200)),
  })
  .strict();
const ListOrdersQuery = z
  .object({ supplierId: Uuid.optional(), view: z.enum(['on_the_way', 'finished']).optional(), ...PageShape })
  .strict();
const SetSettingSchema = z.object({ enabled: z.boolean() }).strict();

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
export class PurchaseOrderController {
  constructor(private readonly orders: PurchaseOrderService) {}

  @Get(`${BASE}/stores/:storeId/purchase-orders`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleListPurchaseOrders(
    @Req() request: TenantContextRequest,
    @IdParam('storeId') storeId: string,
    @Query(new ZodValidationPipe(ListOrdersQuery)) query: z.infer<typeof ListOrdersQuery>,
  ): Promise<Record<string, unknown>> {
    return this.orders.listOrders(sessionCaller(request), storeId, {
      supplierId: query.supplierId ?? null,
      view: query.view ?? null,
      pageToken: query.pageToken ?? null,
      pageSize: query.pageSize ?? null,
    });
  }

  @Post(`${BASE}/stores/:storeId/purchase-orders`)
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleCreatePurchaseOrder(
    @Req() request: TenantContextRequest,
    @IdParam('storeId') storeId: string,
    @Body(new ZodValidationPipe(CreateOrderSchema)) body: z.infer<typeof CreateOrderSchema>,
  ): Promise<Record<string, unknown>> {
    return this.orders.createOrder(sessionCaller(request), storeId, body);
  }

  @Get(`${BASE}/purchase-orders/:orderId`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleGetPurchaseOrder(
    @Req() request: TenantContextRequest,
    @IdParam('orderId') orderId: string,
  ): Promise<Record<string, unknown>> {
    return this.orders.getOrder(sessionCaller(request), orderId);
  }

  @Post(`${BASE}/purchase-orders/:orderId/cancel`)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleCancelPurchaseOrder(
    @Req() request: TenantContextRequest,
    @IdParam('orderId') orderId: string,
  ): Promise<Record<string, unknown>> {
    return this.orders.cancelOrder(sessionCaller(request), orderId);
  }

  @Post(`${BASE}/purchase-orders/:orderId/close`)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('write')
  @Idempotent('required')
  async consoleClosePurchaseOrder(
    @Req() request: TenantContextRequest,
    @IdParam('orderId') orderId: string,
  ): Promise<Record<string, unknown>> {
    return this.orders.closeOrder(sessionCaller(request), orderId);
  }

  @Get(`${BASE}/settings/purchase-orders`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin', 'store_manager')
  @ConsoleRateLimit('cheapRead')
  async consoleGetPurchaseOrdersSetting(@Req() request: TenantContextRequest): Promise<Record<string, unknown>> {
    return this.orders.getSetting(sessionCaller(request));
  }

  @Put(`${BASE}/settings/purchase-orders`)
  @Header('Cache-Control', 'no-store')
  @Roles('owner', 'tenant_admin')
  @ConsoleRateLimit('write')
  async consoleSetPurchaseOrdersSetting(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(SetSettingSchema)) body: z.infer<typeof SetSettingSchema>,
  ): Promise<Record<string, unknown>> {
    return this.orders.setSetting(sessionCaller(request), body.enabled);
  }
}
