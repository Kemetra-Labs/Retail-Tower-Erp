/**
 * RT-454 S2 — the Backend-Core inventory safety feed client (`inventory/inventory-safety-feed.yaml`
 * 1.1.0-draft, RT-449 / RT-451 S2):
 *
 *   GET /api/pos/v1/inventory-safety/snapshot?branch_id=&page_token=&limit=
 *   GET /api/pos/v1/inventory-safety/deltas?since=&branch_id=&limit=
 *
 * GET only. Auth is the device bearer, read in-process through the injected reader and never logged or
 * bridged. The HTTP exchange runs on the shared Backend-Core transport (RT-880).
 *
 * Outcome mapping: 200 readable → ok · 200 off-contract → failed · 401 → unauthorized · 409 (deltas) →
 * snapshot_required · any other status → failed · network, timeout or no credential → unreachable.
 * Never throws. A page is read strictly: one malformed hold fails the whole page, because a hold that is
 * silently dropped would let a held lot look sellable.
 */

import { createBackendTransport, type FetchLike } from '../http/transport.js';

export const SAFETY_SNAPSHOT_PATH = '/api/pos/v1/inventory-safety/snapshot';
export const SAFETY_DELTAS_PATH = '/api/pos/v1/inventory-safety/deltas';
const REQUEST_TIMEOUT_MS = 30_000;
/** 500 holds at well under 1 KB each; bounds memory on an untrusted answer. */
const MAX_BODY_BYTES = 2_000_000;
const PAGE_LIMIT = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REASON_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 900;

export interface SafetyHold {
  readonly holdId: string;
  readonly kind: 'quality_hold' | 'recall_hold';
  readonly trackingIdentityId: string;
  readonly productId: string;
  readonly identityKind: 'batch' | 'serial';
  readonly identityCode: string;
  readonly expiryDate: string | null;
  readonly reasonCode: string;
  readonly recallId: string | null;
  readonly placedAt: string;
}

interface SafetyPageCommon {
  readonly revision: number;
  readonly safetyTtlSeconds: number;
  /** Absent on the wire reads as false (contract 1.1.0: a till treats absence as false). */
  readonly trackedSellingEnabled: boolean;
  readonly servedAt: string;
}

export interface SafetySnapshotPage extends SafetyPageCommon {
  readonly holds: readonly SafetyHold[];
  readonly nextPageToken: string | null;
}

export interface SafetyDeltaPage extends SafetyPageCommon {
  readonly fromRevision: number;
  readonly upserts: readonly SafetyHold[];
  readonly removals: readonly string[];
  readonly hasMore: boolean;
}

type FailureKind = 'unauthorized' | 'failed' | 'unreachable';

export type SnapshotOutcome =
  | { readonly kind: 'ok'; readonly page: SafetySnapshotPage }
  | { readonly kind: FailureKind };

export type DeltaOutcome =
  | { readonly kind: 'ok'; readonly page: SafetyDeltaPage }
  | { readonly kind: FailureKind | 'snapshot_required' };

export interface SafetyFeedClient {
  fetchSnapshotPage(branchId: string, pageToken: string | null): Promise<SnapshotOutcome>;
  fetchDeltas(branchId: string, since: number): Promise<DeltaOutcome>;
}

export interface CreateSafetyFeedClientDeps {
  readonly baseUrl: string;
  readonly fetch: FetchLike;
  /** The sendable device token (null when unpaired or revoked → no request). */
  readonly readToken: () => Promise<string | null>;
}

type Raw = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): Raw | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : null;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isNullable<T>(value: unknown, guard: (v: unknown) => v is T): value is T | null {
  return value === null || guard(value);
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE.test(value);
}

function isHoldKind(value: unknown): value is SafetyHold['kind'] {
  return value === 'quality_hold' || value === 'recall_hold';
}

function isIdentityKind(value: unknown): value is SafetyHold['identityKind'] {
  return value === 'batch' || value === 'serial';
}

function isCode(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128;
}

function isReasonCode(value: unknown): value is string {
  return typeof value === 'string' && REASON_CODE.test(value);
}

function readHold(raw: unknown): SafetyHold | null {
  const v = asRecord(raw);
  if (v === null) return null;
  const ids = isUuid(v.hold_id) && isUuid(v.tracking_identity_id) && isUuid(v.product_id);
  const kinds = isHoldKind(v.kind) && isIdentityKind(v.identity_kind);
  const rest =
    isCode(v.identity_code) &&
    isNullable(v.expiry_date, isDate) &&
    isReasonCode(v.reason_code) &&
    isNullable(v.recall_id, isUuid) &&
    isInstant(v.placed_at);
  if (!ids || !kinds || !rest) return null;
  return {
    holdId: v.hold_id as string,
    kind: v.kind as SafetyHold['kind'],
    trackingIdentityId: v.tracking_identity_id as string,
    productId: v.product_id as string,
    identityKind: v.identity_kind as SafetyHold['identityKind'],
    identityCode: v.identity_code as string,
    expiryDate: v.expiry_date as string | null,
    reasonCode: v.reason_code as string,
    recallId: v.recall_id as string | null,
    placedAt: v.placed_at as string,
  };
}

function readHolds(raw: unknown): SafetyHold[] | null {
  if (!Array.isArray(raw)) return null;
  const holds = raw.map(readHold);
  return holds.includes(null) ? null : (holds as SafetyHold[]);
}

function readRemoval(raw: unknown): string | null {
  const v = asRecord(raw);
  return v !== null && isUuid(v.hold_id) && isUuid(v.tracking_identity_id) ? v.hold_id : null;
}

function readCommon(v: Raw): SafetyPageCommon | null {
  const ttl = v.safety_ttl_seconds;
  const enabled = v.tracked_selling_enabled;
  if (!isRevision(v.revision) || !isInstant(v.served_at)) return null;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl)) return null;
  if (ttl < MIN_TTL_SECONDS || ttl > MAX_TTL_SECONDS) return null;
  if (enabled !== undefined && typeof enabled !== 'boolean') return null;
  return {
    revision: v.revision,
    safetyTtlSeconds: ttl,
    trackedSellingEnabled: enabled === true,
    servedAt: v.served_at,
  };
}

/** The snapshot page when the body matches the contract, else null. */
export function readSnapshotPage(json: unknown): SafetySnapshotPage | null {
  const v = asRecord(json);
  if (v === null) return null;
  const common = readCommon(v);
  const holds = readHolds(v.holds);
  const token = v.next_page_token;
  const tokenOk = token === null || (typeof token === 'string' && token.length > 0);
  if (common === null || holds === null || !tokenOk) return null;
  return { ...common, holds, nextPageToken: token };
}

/** The delta page when the body matches the contract, else null. */
export function readDeltaPage(json: unknown): SafetyDeltaPage | null {
  const v = asRecord(json);
  if (v === null) return null;
  const common = readCommon(v);
  const upserts = readHolds(v.upserts);
  if (common === null || upserts === null || !Array.isArray(v.removals)) return null;
  if (!isRevision(v.from_revision) || typeof v.has_more !== 'boolean') return null;
  const removals = v.removals.map(readRemoval);
  if (removals.includes(null)) return null;
  return {
    ...common,
    fromRevision: v.from_revision,
    upserts,
    removals: removals as string[],
    hasMore: v.has_more,
  };
}

export function createSafetyFeedClient(deps: CreateSafetyFeedClientDeps): SafetyFeedClient {
  const transport = createBackendTransport({
    baseUrl: deps.baseUrl,
    fetch: deps.fetch,
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
  });

  async function get(path: string, query: URLSearchParams) {
    let token: string | null = null;
    try {
      token = await deps.readToken();
    } catch {
      token = null;
    }
    return transport.send({
      method: 'GET',
      path: `${path}?${query.toString()}`,
      bearer: token ?? '',
    });
  }

  return {
    async fetchSnapshotPage(branchId, pageToken) {
      const query = new URLSearchParams({ branch_id: branchId, limit: String(PAGE_LIMIT) });
      if (pageToken !== null) query.set('page_token', pageToken);
      const answer = await get(SAFETY_SNAPSHOT_PATH, query);
      if (answer === null) return { kind: 'unreachable' };
      if (answer.status === 401) return { kind: 'unauthorized' };
      if (answer.status !== 200) return { kind: 'failed' };
      const page = readSnapshotPage(answer.json);
      return page === null ? { kind: 'failed' } : { kind: 'ok', page };
    },
    async fetchDeltas(branchId, since) {
      const query = new URLSearchParams({
        since: String(since),
        branch_id: branchId,
        limit: String(PAGE_LIMIT),
      });
      const answer = await get(SAFETY_DELTAS_PATH, query);
      if (answer === null) return { kind: 'unreachable' };
      if (answer.status === 401) return { kind: 'unauthorized' };
      if (answer.status === 409) return { kind: 'snapshot_required' };
      if (answer.status !== 200) return { kind: 'failed' };
      const page = readDeltaPage(answer.json);
      return page === null ? { kind: 'failed' } : { kind: 'ok', page };
    },
  };
}
