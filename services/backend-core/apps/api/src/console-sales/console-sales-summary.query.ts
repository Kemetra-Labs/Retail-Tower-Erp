/**
 * RT-649 — request schema and the store-page cursor of the console sales
 * summary (`console-sales-summary.openapi.yaml` 1.0.0-draft).
 *
 * `from` and `to` are REQUIRED, inclusive, `to >= from` and `to - from <= 30`
 * (the `consoleListSales` bound); a wider range is a 400, never truncated.
 * `store_id` is optional (one store, or every store in the caller's scope).
 * `.strict()` rejects an unknown key, so a smuggled `tenant_id` is a 400; a
 * repeated key arrives as an array and is a 400. Every refusal here is a 400
 * `validation_error`, raised after the guards and before any read.
 *
 * Cursor. The repo convention (`console-sales`, `shift-closes`): unsigned
 * base64url JSON bound to this operation, the tenant, the store (or its
 * absence), the range and the page size; any other token is a 400. It carries
 * only the last returned store id. The caller's store scope is re-read on
 * every request and never carried, so a hand-built token can only skip
 * stores the caller may already read.
 */
import { z } from "zod";

import { InvalidCursorError, decodeOpaque, encodeOpaque } from "../common/cursor/opaque-cursor";
import {
  LOWER_UUID,
  refineBusinessRange,
  storePeriodCursorShape,
  storePeriodShape,
} from "./console-sales.query";

export const SUMMARY_PAGE_SIZE_DEFAULT = 50;
export const SUMMARY_PAGE_SIZE_MAX = 50;

const DAY_MS = 86_400_000;

export const ConsoleSalesSummaryQuerySchema = z
  .object(storePeriodShape(SUMMARY_PAGE_SIZE_MAX))
  .strict()
  .superRefine(refineBusinessRange);

export type ConsoleSalesSummaryQuery = z.infer<typeof ConsoleSalesSummaryQuerySchema>;

/** Every business date from `from` to `to`, inclusive, ascending. */
export function businessDatesOf(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += DAY_MS) {
    dates.push(new Date(ms).toISOString().slice(0, 10));
  }
  return dates;
}

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

/** A cursor this operation did not issue for this tenant, store, range and page size → 400. */
export class InvalidSalesSummaryCursorError extends InvalidCursorError {
  constructor() {
    super("cursor is not a valid continuation token for this query");
    this.name = "InvalidSalesSummaryCursorError";
  }
}

const OPERATION = "console_sales_summary";

const CursorPayload = z
  .object({
    ...storePeriodCursorShape(OPERATION, SUMMARY_PAGE_SIZE_MAX),
    after: z.string().regex(LOWER_UUID),
  })
  .strict();

type CursorPayload = z.infer<typeof CursorPayload>;

export interface SummaryCursorBinding {
  readonly tenantId: string;
  /** Lower case; null for every store in scope. */
  readonly storeId: string | null;
  readonly from: string;
  readonly to: string;
  readonly pageSize: number;
}

export function encodeSalesSummaryCursor(binding: SummaryCursorBinding, afterStoreId: string): string {
  const payload: CursorPayload = {
    op: OPERATION,
    tenant: binding.tenantId.toLowerCase(),
    store: binding.storeId,
    from: binding.from,
    to: binding.to,
    size: binding.pageSize,
    after: afterStoreId.toLowerCase(),
  };
  return encodeOpaque(payload);
}

/** The last store id of the previous page, or InvalidSalesSummaryCursorError when not issued for `binding`. */
export function decodeSalesSummaryCursor(binding: SummaryCursorBinding, cursor: string): string {
  const payload = decodeOpaque(cursor, CursorPayload, () => new InvalidSalesSummaryCursorError());
  // Re-encoding the binding with the token's position must give the token's exact payload.
  if (cursor !== encodeSalesSummaryCursor(binding, payload.after)) throw new InvalidSalesSummaryCursorError();
  return payload.after;
}
