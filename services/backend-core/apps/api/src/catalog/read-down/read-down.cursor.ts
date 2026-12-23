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
 * Pricing bundle B: a cursor also encodes the sell-path pricing state it was
 * served under (`pa`: served authority `legacy` | `pricing`; under `pricing`
 * also `pr`: the head Pricing Revision, `pb`: the next future price-boundary
 * instant, epoch ms, and `pz`: the store time zone the `store_local` bounds
 * resolved in, each possibly null). Pricing prices change without a
 * catalogue change-log row — an authority flip, a publish advancing the head
 * revision, a scheduled price boundary passing, a store time-zone change
 * moving every `store_local` bound — so the delta read compares
 * the cursor's component with the current state and answers
 * `snapshot_required` on any mismatch, instead of leaving the till selling
 * from a replica priced by the other authority or an older revision. A cursor
 * issued before bundle B has no component (`authority: null`): it is treated
 * as legacy-served, so it keeps working under legacy and re-baselines under
 * pricing. `pf` (either authority) is the authority row's flip sequence, omitted
 * until the tenant's first flip. Without it a legacy cursor held across a cutover
 * AND the rollback after it would see `legacy` on both sides and advance over a
 * period it never observed (spec 044 §7.3); any difference is stale. The
 * snapshot page token carries the same component, pinned on the
 * first page beside the head position, so every page of one snapshot issues
 * the identical cursor (FR-012) even if the state moves mid-walk; the delta
 * read after it then detects the move.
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
 * which would lose precision past 2^53). The authority component's revision
 * and boundary are small safe integers (a revision counter, an epoch-ms
 * instant) and stay numbers.
 */
import { anyJsonObject, decodeOpaque, encodeOpaque } from "../../common/cursor/opaque-cursor";
import type { SellPathPricingState } from "../store-resolution/sell-path-pricing.port";

/** Thrown when an opaque token is malformed or presented under a foreign scope. */
export class ReadDownCursorError extends Error {}

/** The sell-path pricing state a cursor was served under (see the header). */
export type CursorAuthority = SellPathPricingState;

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
  /** The pricing state served under; `null` for a cursor issued before pricing bundle B. */
  readonly authority: CursorAuthority | null;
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

/** The authority component as cursor/page-token fields (`pa`, `pf` once flipped, plus `pr`/`pb`/`pz` under pricing).
 * The `p` prefix keeps these keys distinct from the page token's own fields — notably `a`
 * (afterProductId), which a bare `a` authority key would overwrite when spread beside it. */
export function authorityComponent(authority: CursorAuthority): Record<string, unknown> {
  const flip = authority.flipSequence === null ? {} : { pf: authority.flipSequence };
  return authority.servedAuthority === "legacy"
    ? { pa: "legacy", ...flip }
    : { pa: "pricing", pr: authority.headRevision, pb: authority.nextBoundaryMs, pz: authority.storeTimezone, ...flip };
}

function isNullableZone(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length > 0 && value.length <= 64);
}

function isNullableSafeIntAtLeast(value: unknown, min: number): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= min);
}

/**
 * The authority component of a decoded payload: the state, `null` when the token carries no
 * component (issued before bundle B), or `undefined` when the component is malformed (an unknown
 * authority, a revision/boundary that is not a safe integer or null, a flip sequence that is not a
 * bigint decimal, pricing fields on a legacy component, or any field without an authority). The
 * caller maps `undefined` to its token error, exactly like any other malformed field.
 */
export function decodeAuthorityComponent(
  payload: Record<string, unknown>,
): CursorAuthority | null | undefined {
  const noPricingFields = payload.pr === undefined && payload.pb === undefined && payload.pz === undefined;
  if (payload.pa === undefined) return noPricingFields && payload.pf === undefined ? null : undefined;
  // Absent: never flipped when issued, or issued before the flip sequence was carried.
  if (payload.pf !== undefined && !isDecimalAtMost(payload.pf, BIGINT_MAX)) return undefined;
  const flipSequence = payload.pf ?? null;
  if (payload.pa === "legacy") {
    return noPricingFields
      ? { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence }
      : undefined;
  }
  return payload.pa === "pricing" ? decodePricingComponent(payload, flipSequence) : undefined;
}

function decodePricingComponent(payload: Record<string, unknown>, flipSequence: string | null): CursorAuthority | undefined {
  if (!isNullableSafeIntAtLeast(payload.pr, 0) || !isNullableSafeIntAtLeast(payload.pb, 1)) return undefined;
  // A pricing component issued before the zone was carried has no `pz`: it decodes as null (no
  // zone), which never matches a live store's zone, so its delta read re-baselines once.
  const pz = payload.pz === undefined ? null : payload.pz;
  if (!isNullableZone(pz)) return undefined;
  return { servedAuthority: "pricing", headRevision: payload.pr, nextBoundaryMs: payload.pb, storeTimezone: pz, flipSequence };
}

/**
 * Whether a cursor's authority component no longer matches the current state, so the replica it
 * labels cannot be advanced by deltas and must re-baseline: an authority flip either way (or
 * several, back to the same authority: the flip sequence differs), a publish advancing the head
 * revision, a store time-zone change (every `store_local` bound moves, and with it the prices and
 * the next boundary, with no change-log row and no new revision), or the cursor's next price boundary having passed. A pre-bundle-B cursor (no component) is
 * legacy-served and never flipped: stale under pricing and after any flip.
 */
export function cursorAuthorityStale(
  authority: CursorAuthority | null,
  current: SellPathPricingState,
  nowMs: number,
): boolean {
  if (authority === null) return current.servedAuthority === "pricing" || current.flipSequence !== null;
  if (authority.flipSequence !== current.flipSequence) return true;
  if (authority.servedAuthority !== current.servedAuthority) return true;
  if (authority.servedAuthority === "legacy") return false;
  if (authority.headRevision !== current.headRevision) return true;
  if (authority.storeTimezone !== current.storeTimezone) return true;
  return authority.nextBoundaryMs !== null && nowMs >= authority.nextBoundaryMs;
}

export function encodeCursor(c: SnapshotCursor): string {
  const component = c.authority === null ? {} : authorityComponent(c.authority);
  return c.xid === null
    ? encodeOpaque({ t: c.tenantId, s: c.storeId, q: c.sequence, ...component })
    : encodeOpaque({ t: c.tenantId, s: c.storeId, x: c.xid, q: c.sequence, ...component });
}

/**
 * Decode + scope-validate an opaque cursor. Throws `ReadDownCursorError` if the
 * token is malformed OR bound to a different (tenant, store) than the caller's
 * device principal (FR-024 non-disclosing). A legacy token (no `x`) decodes with
 * `xid: null`; a pre-bundle-B token (no `pa`) with `authority: null`; the caller
 * decides what each means.
 */
export function decodeCursor(
  token: string,
  tenantId: string,
  storeId: string,
): SnapshotCursor {
  // A token that is not base64url JSON, or not a JSON object, is malformed.
  const payload = decodeOpaque(token, anyJsonObject, () => new ReadDownCursorError("malformed cursor"));
  const authority = decodeAuthorityComponent(payload);
  if (
    payload.t !== tenantId ||
    payload.s !== storeId ||
    !isDecimalAtMost(payload.q, BIGINT_MAX) ||
    (payload.x !== undefined && !isDecimalAtMost(payload.x, XID8_MAX)) ||
    authority === undefined
  ) {
    throw new ReadDownCursorError("cursor scope mismatch");
  }
  const xid = typeof payload.x === "string" ? payload.x : null;
  return { tenantId, storeId, xid, sequence: payload.q, authority };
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
