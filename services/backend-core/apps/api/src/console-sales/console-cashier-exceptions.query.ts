/**
 * RT-1837 — request schema and the operator-page cursor of the per-cashier exception summary
 * (`console-cashier-exceptions.openapi.yaml` 1.0.0-draft, `consoleGetCashierExceptionSummary`).
 *
 * `from` and `to` are REQUIRED, inclusive, `to >= from` and at most 92 business days (`to - from <= 91`). This is the
 * operation's own bound (RT-1837 c20479), not `refineBusinessRange`, which caps the sales reads at 31 days. A wider
 * range is a 400, never truncated. `store_id` is optional (one store, or every store in the caller's scope).
 * `.strict()` rejects an unknown key, so a smuggled `tenant_id` is a 400; a repeated key arrives as an array and is a
 * 400. Every refusal here is a 400 `validation_error`, raised after the guards and before any read.
 *
 * Cursor. The repo convention (`console-sales-summary`): unsigned base64url JSON bound to this operation, the tenant,
 * the store (or its absence), the range and the page size; any other token is a 400. It carries only the last returned
 * (store, operator) pair. The caller's store scope is re-read on every request and never carried, so a hand-built token
 * can only skip rows the caller may already read.
 */
import { z } from "zod";

import { InvalidCursorError, decodeOpaque, encodeOpaque } from "../common/cursor/opaque-cursor";
import { BusinessDateSchema, CursorTokenSchema, LOWER_UUID, pageSizeSchema } from "./console-sales.query";

/** Owner-delegated decision (RT-1837): an operator needs at least this many received sales for a rate. */
export const CASHIER_EXCEPTIONS_SAMPLE_FLOOR = 30;
/** The widest range, in business days, inclusive. */
const CASHIER_EXCEPTIONS_MAX_DAYS = 92;
export const CASHIER_EXCEPTIONS_PAGE_SIZE_DEFAULT = 100;
const CASHIER_EXCEPTIONS_PAGE_SIZE_MAX = 200;

const DAY_MS = 86_400_000;

/** `to >= from` and at most 92 business days (`to - from <= 91`); never truncated. */
export function refineExceptionRange(q: { readonly from: string; readonly to: string }, ctx: z.RefinementCtx): void {
  const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / DAY_MS;
  if (days < 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "to must not be before from" });
  } else if (days > CASHIER_EXCEPTIONS_MAX_DAYS - 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "the range is at most 92 business days" });
  }
}

/** Lower case: the one value that is scope-checked, cursor-bound and queried. */
export const StoreRefSchema = z.string().uuid().transform((id) => id.toLowerCase());

export const CashierExceptionQuerySchema = z
  .object({
    from: BusinessDateSchema,
    to: BusinessDateSchema,
    store_id: StoreRefSchema.optional(),
    page_size: pageSizeSchema(CASHIER_EXCEPTIONS_PAGE_SIZE_MAX).optional(),
    cursor: CursorTokenSchema.optional(),
  })
  .strict()
  .superRefine(refineExceptionRange);

export type CashierExceptionQuery = z.infer<typeof CashierExceptionQuerySchema>;

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

/** A cursor this operation did not issue for this tenant, store, range and page size → 400. */
export class InvalidCashierExceptionCursorError extends InvalidCursorError {
  constructor() {
    super("cursor is not a valid continuation token for this query");
    this.name = "InvalidCashierExceptionCursorError";
  }
}

const OPERATION = "console_cashier_exceptions";

const LowerUuid = z.string().regex(LOWER_UUID);

/** The binding (`op`, `tenant`, `store`, `range`, `size`) and the position (`after`), each a closed object. */
const CursorPayload = z
  .object({
    op: z.literal(OPERATION),
    tenant: LowerUuid,
    store: LowerUuid.nullable(),
    range: z.tuple([BusinessDateSchema, BusinessDateSchema]),
    size: z.number().int().min(1).max(CASHIER_EXCEPTIONS_PAGE_SIZE_MAX),
    after: z.object({ store: LowerUuid, operator: LowerUuid }).strict(),
  })
  .strict();

type CursorPayload = z.infer<typeof CursorPayload>;

export interface CashierExceptionCursorBinding {
  readonly tenantId: string;
  /** Lower case; null for every store in scope. */
  readonly storeId: string | null;
  readonly from: string;
  readonly to: string;
  readonly pageSize: number;
}

/** The last (store, operator) pair of a page, both lower case. */
export interface OperatorKey {
  readonly storeId: string;
  readonly operatorUserId: string;
}

export function encodeCashierExceptionCursor(binding: CashierExceptionCursorBinding, after: OperatorKey): string {
  const payload: CursorPayload = {
    op: OPERATION,
    tenant: binding.tenantId.toLowerCase(),
    store: binding.storeId,
    range: [binding.from, binding.to],
    size: binding.pageSize,
    after: { store: after.storeId.toLowerCase(), operator: after.operatorUserId.toLowerCase() },
  };
  return encodeOpaque(payload);
}

/** The last pair of the previous page, or InvalidCashierExceptionCursorError when not issued for `binding`. */
export function decodeCashierExceptionCursor(binding: CashierExceptionCursorBinding, cursor: string): OperatorKey {
  const payload = decodeOpaque(cursor, CursorPayload, () => new InvalidCashierExceptionCursorError());
  const after = { storeId: payload.after.store, operatorUserId: payload.after.operator };
  // Re-encoding the binding with the token's position must give the token's exact payload.
  if (cursor !== encodeCashierExceptionCursor(binding, after)) throw new InvalidCashierExceptionCursorError();
  return after;
}
