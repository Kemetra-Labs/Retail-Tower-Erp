/**
 * Opaque, monotonic, scope-bound cursor codec for 010 read-down (R2).
 *
 * A cursor encodes `(tenant_id, store_id, writer_xid, sequence)`: a POSITION in
 * the change log ordered by `(writer_xid, sequence)` (RT-1625). Every row at or
 * before the position has been served, and no row can still appear at or before
 * it, because the delta read only serves rows whose writer transaction finished
 * before its snapshot (`writer_xid < pg_snapshot_xmin`). A snapshot cursor is
 * the position `(xmin, 0)`: everything written by a transaction that finished
 * before the snapshot read.
 *
 * It is OPAQUE to the consumer (base64url JSON) so the mechanism (research
 * R1/R9) can evolve without a contract break. The store scope is carried so a
 * cursor presented under another scope is rejected non-disclosingly (FR-024) —
 * the decode validates it against the device principal's resolved
 * (tenant_id, store_id).
 *
 * LEGACY (before RT-1625): a token with no `x` carried only a change-log
 * sequence. That cursor can sit past a lower sequence that committed late, so it
 * decodes with `xid: null` and the delta read answers `snapshot_required` (a
 * re-baseline) instead of trusting it.
 *
 * No new dependency (T011 [SIGN-OFF]) — base64url of existing ids + two bigint
 * strings. Both stay STRINGS end-to-end (64-bit; never parsed to a JS number,
 * which would lose precision past 2^53).
 */
import { anyJsonObject, decodeOpaque, encodeOpaque } from "../../common/cursor/opaque-cursor";

/** Thrown when an opaque token is malformed or presented under a foreign scope. */
export class ReadDownCursorError extends Error {}

export interface SnapshotCursor {
  readonly tenantId: string;
  readonly storeId: string;
  /**
   * Writer transaction id (xid8) of the position, as a decimal string; `null`
   * for a legacy (pre-RT-1625) sequence-only cursor, which is never trusted.
   */
  readonly xid: string | null;
  /** Change-log sequence of the position as a decimal string (64-bit; never a JS number). */
  readonly sequence: string;
}

/** A position the service can trust (never a legacy cursor). */
export interface CursorPosition {
  readonly xid: string;
  readonly sequence: string;
}

/** Postgres bigint max (the change-log `sequence`). */
const BIGINT_MAX = 9223372036854775807n;
/** xid8 max (an unsigned 64-bit transaction id). */
const XID8_MAX = 18446744073709551615n;

/**
 * A decimal-digit string no larger than `max`. A larger value would reach a
 * `$n::bigint` / `$n::xid8` parameter as a database error (a 500), never a
 * cursor error.
 */
function isDecimalAtMost(value: unknown, max: bigint): value is string {
  return typeof value === "string" && /^\d{1,20}$/.test(value) && BigInt(value) <= max;
}

export function encodeCursor(c: SnapshotCursor): string {
  return c.xid === null
    ? encodeOpaque({ t: c.tenantId, s: c.storeId, q: c.sequence })
    : encodeOpaque({ t: c.tenantId, s: c.storeId, x: c.xid, q: c.sequence });
}

/**
 * Decode + scope-validate an opaque cursor. Throws `ReadDownCursorError` if the
 * token is malformed OR bound to a different (tenant, store) than the caller's
 * device principal (FR-024 non-disclosing). A legacy token (no `x`) decodes with
 * `xid: null`; the caller decides what a legacy cursor means.
 */
export function decodeCursor(
  token: string,
  tenantId: string,
  storeId: string,
): SnapshotCursor {
  // A token that is not base64url JSON, or not a JSON object, is malformed.
  const payload = decodeOpaque(token, anyJsonObject, () => new ReadDownCursorError("malformed cursor"));
  if (
    payload.t !== tenantId ||
    payload.s !== storeId ||
    !isDecimalAtMost(payload.q, BIGINT_MAX) ||
    (payload.x !== undefined && !isDecimalAtMost(payload.x, XID8_MAX))
  ) {
    throw new ReadDownCursorError("cursor scope mismatch");
  }
  const xid = typeof payload.x === "string" ? payload.x : null;
  return { tenantId, storeId, xid, sequence: payload.q };
}

/** Compare two positions in `(writer_xid, sequence)` order: negative, zero or positive. */
export function comparePositions(a: CursorPosition, b: CursorPosition): number {
  const ax = BigInt(a.xid);
  const bx = BigInt(b.xid);
  if (ax !== bx) return ax < bx ? -1 : 1;
  const aq = BigInt(a.sequence);
  const bq = BigInt(b.sequence);
  if (aq === bq) return 0;
  return aq < bq ? -1 : 1;
}
