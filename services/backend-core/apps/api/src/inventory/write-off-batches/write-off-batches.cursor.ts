/**
 * Opaque keyset cursor for `listWriteOffBatches` (RTV-71): the last row's sort key, bound to the tenant, store and
 * product it was issued for. It only says where to continue; the caller's access is checked again on every page.
 */
import { z } from 'zod';

import { decodeOpaque, encodeOpaque } from '../../common/cursor/opaque-cursor';
import { isCalendarDate } from '../tracking-identity.cursor';

export interface WriteOffBatchListKey {
  readonly tenantId: string;
  readonly storeId: string;
  readonly productId: string;
}

export interface WriteOffBatchSortKey {
  /** 0 for a batch with stock in the store, 1 for one without. */
  readonly rank: 0 | 1;
  /** `YYYY-MM-DD`, or `infinity` for no expiry date. */
  readonly expiry: string;
  readonly code: string;
  readonly id: string;
}

const PayloadSchema = z
  .object({
    t: z.string().uuid(),
    s: z.string().uuid(),
    p: z.string().uuid(),
    r: z.union([z.literal(0), z.literal(1)]),
    e: z.union([z.literal('infinity'), z.string().refine(isCalendarDate)]),
    // The database counts characters and this counts UTF-16 units: a 128-character code can be 256 of them.
    c: z.string().min(1).max(256),
    i: z.string().uuid(),
  })
  .strict();

export function encodeWriteOffBatchCursor(list: WriteOffBatchListKey, at: WriteOffBatchSortKey): string {
  return encodeOpaque({
    t: list.tenantId.toLowerCase(),
    s: list.storeId.toLowerCase(),
    p: list.productId.toLowerCase(),
    r: at.rank,
    e: at.expiry,
    c: at.code,
    i: at.id,
  });
}

/** `invalid` builds the error for a malformed cursor, or one of another list. */
export function decodeWriteOffBatchCursor(
  token: string,
  list: WriteOffBatchListKey,
  invalid: () => Error,
): WriteOffBatchSortKey {
  const d = decodeOpaque(token, PayloadSchema, invalid);
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  if (!same(d.t, list.tenantId) || !same(d.s, list.storeId) || !same(d.p, list.productId)) throw invalid();
  return { rank: d.r, expiry: d.e, code: d.c, id: d.i };
}
