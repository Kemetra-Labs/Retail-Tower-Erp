/**
 * RTV-167 — request schema and the row cursor of `consoleGetSalesByProduct`
 * (`console-sales-by-product.openapi.yaml`).
 *
 * `from` and `to` are REQUIRED, inclusive, at most 31 business days (the summary's bound).
 * `store_id` is optional (one store, or every store in the caller's scope). `.strict()`: an unknown
 * or repeated key is a 400 `validation_error`, raised after the guards and before any read.
 *
 * Cursor (the repo convention): base64url JSON bound to this operation, the tenant, the store (or its
 * absence), the range and the page size. It carries the last row's place in the list order; the
 * caller's store scope is re-read on every request and never carried.
 */
import { z } from "zod";

import { InvalidCursorError, decodeOpaque, encodeOpaque } from "../common/cursor/opaque-cursor";
import type { ProductSalesPosition } from "../sales";
import { BusinessDateSchema, CursorTokenSchema, LOWER_UUID, pageSizeSchema, refineBusinessRange } from "./console-sales.query";

export const BY_PRODUCT_PAGE_SIZE_DEFAULT = 50;
/** Large enough that a shop's whole list for a period is normally one request (the download). */
export const BY_PRODUCT_PAGE_SIZE_MAX = 999;

export const ConsoleSalesByProductQuerySchema = z
  .object({
    store_id: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase())
      .optional(),
    from: BusinessDateSchema,
    to: BusinessDateSchema,
    cursor: CursorTokenSchema.optional(),
    page_size: pageSizeSchema(BY_PRODUCT_PAGE_SIZE_MAX).optional(),
  })
  .strict()
  .superRefine(refineBusinessRange);

export type ConsoleSalesByProductQuery = z.infer<typeof ConsoleSalesByProductQuerySchema>;

export class InvalidSalesByProductCursorError extends InvalidCursorError {
  constructor() {
    super("cursor is not a valid continuation token for this query");
    this.name = "InvalidSalesByProductCursorError";
  }
}

const OPERATION = "console_sales_by_product";

const CursorPayload = z
  .object({
    op: z.literal(OPERATION),
    tenant: z.string().regex(LOWER_UUID),
    store: z.string().regex(LOWER_UUID).nullable(),
    from: BusinessDateSchema,
    to: BusinessDateSchema,
    size: z.number().int().min(1).max(BY_PRODUCT_PAGE_SIZE_MAX),
    currency: z.string().regex(/^[A-Z]{3}$/),
    net: z.string().regex(/^-?\d{1,19}(\.\d{1,6})?$/),
    row: z.string().regex(/^[0-9a-f]{32}$/),
  })
  .strict();

type CursorPayload = z.infer<typeof CursorPayload>;

export interface ByProductCursorBinding {
  readonly tenantId: string;
  /** Lower case; null for every store in scope. */
  readonly storeId: string | null;
  readonly from: string;
  readonly to: string;
  readonly pageSize: number;
}

export function encodeSalesByProductCursor(binding: ByProductCursorBinding, at: ProductSalesPosition): string {
  const payload: CursorPayload = {
    op: OPERATION,
    tenant: binding.tenantId.toLowerCase(),
    store: binding.storeId,
    from: binding.from,
    to: binding.to,
    size: binding.pageSize,
    currency: at.currencyCode,
    net: at.netValue,
    row: at.rowKey,
  };
  return encodeOpaque(payload);
}

/** The position after the previous page, or InvalidSalesByProductCursorError when not issued for `binding`. */
export function decodeSalesByProductCursor(binding: ByProductCursorBinding, cursor: string): ProductSalesPosition {
  const p = decodeOpaque(cursor, CursorPayload, () => new InvalidSalesByProductCursorError());
  const at = { currencyCode: p.currency, netValue: p.net, rowKey: p.row };
  if (cursor !== encodeSalesByProductCursor(binding, at)) throw new InvalidSalesByProductCursorError();
  return at;
}
