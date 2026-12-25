/**
 * RTV-143 — opaque keyset cursor of `consoleListNotSellingStock` (`inventory/not-selling.yaml`).
 *
 * The list is ordered by `(stateRank, since, storeId, productId)` ascending: `stateRank` 0 = `no_sale`, 1 =
 * `cannot_tell`; `since` is the pair's last arrival, or its first stock record when none is on record, as UTC text with
 * six fractional digits, so a page boundary inside one millisecond neither repeats nor skips a row. The repo convention
 * (`reorder-suggestions.cursor.ts`): unsigned base64url JSON bound to this operation, the tenant and the `store_id`
 * filter; any other token is refused (`NotSellingCursorError` → 400). It carries only the keyset position: the service
 * re-resolves the caller's store scope on every page.
 */
import { z } from "zod";

import {
  InvalidCursorError,
  KEY_INSTANT,
  decodeOpaque,
  encodeOpaque,
  filterDigest,
  namesRealInstant,
} from "../../common/cursor/opaque-cursor";
import { UUID_RE as LOWER_UUID } from "../../common/ids";

export class NotSellingCursorError extends InvalidCursorError {
  constructor() {
    super("cursor is not a valid continuation token for this query");
    this.name = "NotSellingCursorError";
  }
}

/** What a cursor is bound to. */
export interface NotSellingCursorBinding {
  readonly tenantId: string;
  /** The request's `store_id` (lower-case), null when the read covers the whole scope. */
  readonly storeId: string | null;
}

/** The last row of a page. */
export interface NotSellingKeyset {
  readonly stateRank: 0 | 1;
  /** `YYYY-MM-DDTHH:MM:SS.ffffffZ`. */
  readonly sinceKey: string;
  readonly storeId: string;
  readonly productId: string;
}

const OPERATION = "not_selling_stock";

const lowerUuid = z.string().regex(LOWER_UUID);

const CursorPayload = z
  .object({
    op: z.literal(OPERATION),
    tenant: lowerUuid,
    digest: z.string().min(1),
    rank: z.union([z.literal(0), z.literal(1)]),
    since: z.string().regex(KEY_INSTANT).refine(namesRealInstant),
    store: lowerUuid,
    product: lowerUuid,
  })
  .strict();

type CursorPayload = z.infer<typeof CursorPayload>;

function digestOf(binding: NotSellingCursorBinding): string {
  return filterDigest([binding.storeId?.toLowerCase() ?? null]);
}

export function encodeNotSellingCursor(binding: NotSellingCursorBinding, keyset: NotSellingKeyset): string {
  const payload: CursorPayload = {
    op: OPERATION,
    tenant: binding.tenantId.toLowerCase(),
    digest: digestOf(binding),
    rank: keyset.stateRank,
    since: keyset.sinceKey,
    store: keyset.storeId.toLowerCase(),
    product: keyset.productId.toLowerCase(),
  };
  return encodeOpaque(payload);
}

/** The keyset position of `cursor`, or NotSellingCursorError when it was not issued for `binding`. */
export function decodeNotSellingCursor(binding: NotSellingCursorBinding, cursor: string): NotSellingKeyset {
  const p = decodeOpaque(cursor, CursorPayload, () => new NotSellingCursorError());
  if (p.tenant !== binding.tenantId.toLowerCase() || p.digest !== digestOf(binding)) throw new NotSellingCursorError();
  return { stateRank: p.rank, sinceKey: p.since, storeId: p.store, productId: p.product };
}
