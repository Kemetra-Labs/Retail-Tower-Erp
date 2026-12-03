/**
 * RT-1691 (W10 I-10b): the HTTP pieces the purchasing controllers share: the contract's value schemas, the page query,
 * the id parameter pipe and the session caller.
 */
import { Param, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';

import { ZodValidationPipe } from '../common/zod-validation.pipe';
import type { TenantContextRequest } from '../context';
import type { PurchasingCaller } from './purchasing.base';

export const BASE = 'api/v1/purchasing';

export const Uuid = z.string().uuid();
/** Contract `NonNegativeAmount`. */
export const NonNegativeDecimal = z.string().regex(/^[0-9]{1,13}(\.[0-9]{1,6})?$/);
/** Contract `PositiveAmount` / `PositiveQuantity`. */
export const PositiveDecimal = z.string().regex(/^(?!0+(?:\.0+)?$)[0-9]{1,13}(\.[0-9]{1,6})?$/);
export const Note = z.string().max(500);
export const BooleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Contract `CreateGoodsReceiptLine`. */
export const GoodsLineSchema = z
  .object({
    tenantProductRef: Uuid,
    quantity: PositiveDecimal,
    stockingUnit: z.string().min(1).max(32),
    unitCost: NonNegativeDecimal,
  })
  .strict();

export const PageShape = {
  pageToken: z.string().min(1).max(512).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
};

export const IdParam = (name: string): ParameterDecorator => Param(name, new ZodValidationPipe(Uuid));

/** The session's tenant and actor; a request without both is 401 (the guards normally refuse it first). */
export function sessionCaller(request: TenantContextRequest): PurchasingCaller {
  const context = request.context;
  const tenantId = context?.tenantId ?? null;
  const userId = context?.userId ?? null;
  if (context === undefined || tenantId === null || userId === null) throw new UnauthorizedException('Unauthorized');
  const requestId = (request as { requestId?: unknown }).requestId;
  return { tenantId, userId, context, requestId: typeof requestId === 'string' ? requestId : null };
}
