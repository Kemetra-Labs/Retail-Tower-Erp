/**
 * RT-1840 — opaque keyset cursor of `consoleListReorderSuggestions` (`inventory/reorder-suggestions.yaml`).
 *
 * The list is ordered by `(stateRank, coverKey, storeId, productId)` ascending: `stateRank` 0 = `ok`, 1 =
 * `no_recent_sales`, 2 = `unknown`; `coverKey` is the exact days-of-cover order key of an `ok` row (an integer as a digit
 * string, `0` otherwise). The repo convention (`movement-list.cursor.ts`, `console-sales`): unsigned base64url JSON bound
 * to this operation, the tenant and a digest of every filter (`store_id`, `target_cover_days`); any other token is
 * refused (`ReorderSuggestionsCursorError` → 400). It carries only the keyset position. The caller's store scope is
 * never in it: the service re-resolves the scope on every page and ANDs the position with it, so a hand-built token can
 * only reposition the walk inside rows the caller may already read.
 *
 * Every page is computed afresh from the data committed by then, so the walk is stable (no row twice, none skipped) while
 * the underlying figures do not change; a row whose figures change between two pages moves to its new position.
 */
import { createHash } from "node:crypto";

import { z } from "zod";

import { InvalidCursorError, decodeOpaque, encodeOpaque } from "../../common/cursor/opaque-cursor";
import { UUID_RE as LOWER_UUID } from "../../common/ids";

export class ReorderSuggestionsCursorError extends InvalidCursorError {
  constructor() {
    super("cursor is not a valid continuation token for this query");
    this.name = "ReorderSuggestionsCursorError";
  }
}

/** What a cursor is bound to. */
export interface ReorderCursorBinding {
  readonly tenantId: string;
  /** The request's `store_id` (lower-case), null when the read covers the whole scope. */
  readonly storeId: string | null;
  readonly targetCoverDays: number;
}

/** The last row of a page. */
export interface ReorderKeyset {
  readonly stateRank: 0 | 1 | 2;
  /** A non-negative integer as decimal digits. */
  readonly coverKey: string;
  readonly storeId: string;
  readonly productId: string;
}

const OPERATION = "reorder_suggestions";

const CursorPayload = z
  .object({
    op: z.literal(OPERATION),
    tenant: z.string().regex(LOWER_UUID),
    digest: z.string().min(1),
    rank: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    key: z.string().regex(/^(0|[1-9][0-9]{0,99})$/),
    store: z.string().regex(LOWER_UUID),
    product: z.string().regex(LOWER_UUID),
  })
  .strict();

type CursorPayload = z.infer<typeof CursorPayload>;

function digestOf(binding: ReorderCursorBinding): string {
  const ordered = [binding.storeId?.toLowerCase() ?? null, binding.targetCoverDays];
  return createHash("sha256").update(JSON.stringify(ordered), "utf8").digest("base64url").slice(0, 22);
}

export function encodeReorderCursor(binding: ReorderCursorBinding, keyset: ReorderKeyset): string {
  const payload: CursorPayload = {
    op: OPERATION,
    tenant: binding.tenantId.toLowerCase(),
    digest: digestOf(binding),
    rank: keyset.stateRank,
    key: keyset.coverKey,
    store: keyset.storeId.toLowerCase(),
    product: keyset.productId.toLowerCase(),
  };
  return encodeOpaque(payload);
}

/** The keyset position of `cursor`, or ReorderSuggestionsCursorError when it was not issued for `binding`. */
export function decodeReorderCursor(binding: ReorderCursorBinding, cursor: string): ReorderKeyset {
  const p = decodeOpaque(cursor, CursorPayload, () => new ReorderSuggestionsCursorError());
  if (p.tenant !== binding.tenantId.toLowerCase() || p.digest !== digestOf(binding)) {
    throw new ReorderSuggestionsCursorError();
  }
  if (p.rank !== 0 && p.key !== "0") throw new ReorderSuggestionsCursorError();
  return { stateRank: p.rank, coverKey: p.key, storeId: p.store, productId: p.product };
}
