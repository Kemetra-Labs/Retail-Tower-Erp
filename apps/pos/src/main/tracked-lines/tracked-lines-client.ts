/**
 * RT-454 S3 — the Backend-Core tracked-lines client (`pos-sales/tracked-lines.yaml` 1.0.0-draft, RT-450 /
 * RT-451):
 *
 *   GET  /api/pos/v1/products/{productId}/tracked-lots      (posListTrackedLots)
 *   POST /api/pos/v1/tracked-line-validations                (posValidateTrackedLine, the TLV)
 *
 * Credential, as on `captureSale`: a manager or admin sends the `pos_operator` envelope; a cashier sends
 * the device token with `operatorUserId` in the body. The tenant, store and terminal come only from the
 * credential, never from this client. Nothing here is logged or bridged.
 *
 * Outcome mapping (contract: "a 200 is the only signal that the TLV succeeded"): a contract-valid 200 →
 * ok; anything else (a 4xx, a 5xx, a 429, an off-contract 200, a timeout, a network fault or no
 * credential) → unavailable, and the till does not complete a tracked line. No Idempotency-Key, on
 * purpose: every TLV is a new validation. Never throws.
 */

import { createBackendTransport, type FetchLike } from '../http/transport.js';

export const TRACKED_LINE_VALIDATIONS_PATH = '/api/pos/v1/tracked-line-validations';
export const trackedLotsPath = (productId: string): string =>
  `/api/pos/v1/products/${encodeURIComponent(productId)}/tracked-lots`;

const REQUEST_TIMEOUT_MS = 10_000;
/** 500 lots at well under 300 bytes each; bounds memory on an untrusted answer. */
const MAX_BODY_BYTES = 500_000;
const MAX_LOTS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^-?[0-9]{1,15}(\.[0-9]{1,6})?$/;

export type TrackedLineCredential =
  | { readonly kind: 'envelope'; readonly token: string }
  | { readonly kind: 'device'; readonly token: string; readonly operatorUserId: string };

export interface TrackedLot {
  readonly identityId: string;
  readonly code: string;
  readonly expiryDate: string | null;
}

interface TrackedLotRow extends TrackedLot {
  readonly fefoRank: number | null;
  readonly sellablePosition: string | null;
}

export interface TrackedLotList {
  readonly productId: string;
  readonly businessDate: string;
  readonly fefoPolicy: 'off' | 'suggest';
  readonly safetyRevision: number;
  readonly lots: readonly TrackedLotRow[];
}

const TRACKED_LINE_REFUSALS = [
  'unknown_identity',
  'wrong_product',
  'expired',
  'held',
  'recalled',
  'profile_mismatch',
  'not_sellable',
] as const;
type TrackedLineRefusal = (typeof TRACKED_LINE_REFUSALS)[number];

export type TrackingSelection = 'scanned' | 'fefo_suggested' | 'operator_selected';

export type TrackedLineIdentity =
  | { readonly identityId: string }
  | { readonly code: string; readonly expiryDate?: string };

export interface ValidateTrackedLineInput {
  readonly productId: string;
  readonly identity: TrackedLineIdentity;
  /** Strictly positive decimal string, as the till holds it. */
  readonly quantity: string;
  readonly selection: TrackingSelection;
  readonly draftLineRef: string;
}

interface ValidationCommon {
  readonly validationId: string;
  readonly validatedAt: string;
  readonly safetyRevision: number;
}

export type TrackedLineValidation =
  | (ValidationCommon & {
      readonly outcome: 'accepted';
      readonly identity: TrackedLot;
      readonly fefoSuggestion: TrackedLot | null;
    })
  | (ValidationCommon & { readonly outcome: 'refused'; readonly reason: TrackedLineRefusal });

type LotsOutcome =
  | { readonly kind: 'ok'; readonly list: TrackedLotList }
  | { readonly kind: 'unavailable' };

type ValidateOutcome =
  | { readonly kind: 'ok'; readonly validation: TrackedLineValidation }
  | { readonly kind: 'unavailable' };

export interface TrackedLinesClient {
  listLots(productId: string, credential: TrackedLineCredential): Promise<LotsOutcome>;
  validate(
    input: ValidateTrackedLineInput,
    credential: TrackedLineCredential,
  ): Promise<ValidateOutcome>;
}

export interface CreateTrackedLinesClientDeps {
  readonly baseUrl: string;
  readonly fetch: FetchLike;
}

/** A JSON object from an untrusted answer, read field by field. */
const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE.test(v);
const isCode = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 1 && v.length <= 128;
const isRevision = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isInstant = (v: unknown): v is string =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v));

function readLot(raw: unknown): TrackedLot | null {
  const v = asRecord(raw);
  if (v === null || !isUuid(v.identityId) || !isCode(v.code)) return null;
  if (v.expiryDate !== null && !isDate(v.expiryDate)) return null;
  return { identityId: v.identityId, code: v.code, expiryDate: v.expiryDate };
}

function readLotRow(raw: unknown): TrackedLotRow | null {
  const lot = readLot(raw);
  const v = asRecord(raw);
  if (lot === null || v === null) return null;
  const { fefoRank, sellablePosition } = v;
  const rankOk =
    fefoRank === null ||
    (typeof fefoRank === 'number' && Number.isSafeInteger(fefoRank) && fefoRank >= 1);
  const positionOk =
    sellablePosition === null ||
    (typeof sellablePosition === 'string' && DECIMAL.test(sellablePosition));
  if (!rankOk || !positionOk) return null;
  return { ...lot, fefoRank: fefoRank, sellablePosition };
}

/** The lot list when the body matches the contract, else null. */
export function readLotList(json: unknown, productId: string): TrackedLotList | null {
  const v = asRecord(json);
  if (v === null || v.productId !== productId || !isDate(v.businessDate)) return null;
  if (v.fefoPolicy !== 'off' && v.fefoPolicy !== 'suggest') return null;
  if (!isRevision(v.safetyRevision) || !Array.isArray(v.lots) || v.lots.length > MAX_LOTS) {
    return null;
  }
  const lots = v.lots.map(readLotRow);
  if (lots.includes(null)) return null;
  return {
    productId,
    businessDate: v.businessDate,
    fefoPolicy: v.fefoPolicy,
    safetyRevision: v.safetyRevision,
    lots: lots as TrackedLotRow[],
  };
}

function isRefusal(value: unknown): value is TrackedLineRefusal {
  return (TRACKED_LINE_REFUSALS as readonly unknown[]).includes(value);
}

/** The TLV answer when the body matches the contract, else null. */
export function readValidation(json: unknown): TrackedLineValidation | null {
  const v = asRecord(json);
  if (v === null || !isUuid(v.validationId) || !isInstant(v.validatedAt)) return null;
  if (!isRevision(v.safetyRevision)) return null;
  const common = {
    validationId: v.validationId,
    validatedAt: v.validatedAt,
    safetyRevision: v.safetyRevision,
  };
  if (v.outcome === 'refused') {
    return isRefusal(v.reason) ? { ...common, outcome: 'refused', reason: v.reason } : null;
  }
  if (v.outcome !== 'accepted') return null;
  const identity = readLot(v.identity);
  const fefoSuggestion = v.fefoSuggestion === null ? null : readLot(v.fefoSuggestion);
  if (identity === null || (v.fefoSuggestion !== null && fefoSuggestion === null)) return null;
  return { ...common, outcome: 'accepted', identity, fefoSuggestion };
}

/** The request body; `operatorUserId` only on the device path (absent with the envelope). */
export function validationBody(
  input: ValidateTrackedLineInput,
  credential: TrackedLineCredential,
): string {
  return JSON.stringify({
    productId: input.productId,
    identity: input.identity,
    quantity: input.quantity,
    selection: input.selection,
    draftLineRef: input.draftLineRef,
    ...(credential.kind === 'device' ? { operatorUserId: credential.operatorUserId } : {}),
  });
}

export function createTrackedLinesClient(deps: CreateTrackedLinesClientDeps): TrackedLinesClient {
  const transport = createBackendTransport({
    baseUrl: deps.baseUrl,
    fetch: deps.fetch,
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
  });

  return {
    async listLots(productId, credential) {
      if (!isUuid(productId)) return { kind: 'unavailable' };
      const answer = await transport.send({
        method: 'GET',
        path: trackedLotsPath(productId),
        bearer: credential.token,
      });
      if (answer?.status !== 200) return { kind: 'unavailable' };
      const list = readLotList(answer.json, productId);
      return list === null ? { kind: 'unavailable' } : { kind: 'ok', list };
    },
    async validate(input, credential) {
      const answer = await transport.send({
        method: 'POST',
        path: TRACKED_LINE_VALIDATIONS_PATH,
        bearer: credential.token,
        headers: { 'Content-Type': 'application/json' },
        body: validationBody(input, credential),
      });
      if (answer?.status !== 200) return { kind: 'unavailable' };
      const validation = readValidation(answer.json);
      return validation === null ? { kind: 'unavailable' } : { kind: 'ok', validation };
    },
  };
}
