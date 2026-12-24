/**
 * Opaque keyset cursor of the write-off request list (RTV-28), bound to the store filter, the state and the "I can
 * approve" filter it was issued for. A cursor used anywhere else, or a malformed one, is a 400.
 */
import { z } from 'zod';

import { decodeOpaque, encodeOpaque, InvalidCursorError, isCalendarInstant } from '../../common/cursor/opaque-cursor';
import { REQUEST_STATES, type RequestState } from './write-off-request.store';

export interface RequestListFilter {
  readonly tenantId: string;
  readonly storeId: string | null;
  readonly state: RequestState;
  readonly canApprove: boolean;
}

export interface RequestListPosition {
  readonly createdAtKey: string;
  readonly id: string;
}

const PayloadSchema = z
  .object({
    t: z.string().uuid(),
    s: z.string().uuid().nullable(),
    f: z.enum(REQUEST_STATES),
    m: z.boolean(),
    c: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/).refine(isCalendarInstant),
    i: z.string().uuid(),
  })
  .strict();

export function encodeRequestCursor(filter: RequestListFilter, position: RequestListPosition): string {
  return encodeOpaque({
    t: filter.tenantId.toLowerCase(),
    s: filter.storeId?.toLowerCase() ?? null,
    f: filter.state,
    m: filter.canApprove,
    c: position.createdAtKey,
    i: position.id,
  });
}

export function decodeRequestCursor(token: string, filter: RequestListFilter): RequestListPosition {
  const d = decodeOpaque(token, PayloadSchema, () => new InvalidCursorError());
  const issuedHere =
    d.t === filter.tenantId.toLowerCase() &&
    d.s === (filter.storeId?.toLowerCase() ?? null) &&
    d.f === filter.state &&
    d.m === filter.canApprove;
  if (!issuedHere) throw new InvalidCursorError();
  return { createdAtKey: d.c, id: d.i };
}
