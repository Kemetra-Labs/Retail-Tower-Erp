/**
 * RT-1836 — the record side: validate one untrusted `lostDemand:record` request and queue it.
 *
 * The renderer is never trusted (Electron security, behavioural tier). `parseLostDemandRequest` accepts
 * only a closed plain object with:
 *   • `reason` from the contract enum and `item_kind` from its enum;
 *   • exactly the one subject field `item_kind` names, and no other subject field (not even null):
 *       product → `product_id`, a UUID (lower-cased before it is stored);
 *       barcode → `barcode`, 1..200 characters once trimmed, no control character;
 *       text    → `description`, re-screened here with the shared PII screen and stored normalised;
 *   • `quantity`, an integer 1..99.
 * Anything else is `invalid_request`; a description that fails the screen is `pii_suspected` (or
 * `too_short`), never echoed.
 *
 * The recorder adds what only main may know: the pairing scope (unpaired → refused), the admitted cashier who
 * records it (RT-1845: the session's `user_id` when it is a cashier session holding a server admission, else
 * null; never a renderer field), a UUIDv7 event key,
 * the store business day (`businessDayOf`, the one store-day rule the sale and unknown-item paths use) and
 * the instant. It never throws: a write failure is `failed`, reported by key-free diagnostics.
 */
import { businessDayOf } from '../../shared/time/business-day.js';
import { checkDescription, hasControl } from '../../shared/lost-demand/pii-screen.js';
import {
  LOST_DEMAND_BARCODE_MAX,
  LOST_DEMAND_ITEM_KINDS,
  LOST_DEMAND_QUANTITY_MAX,
  LOST_DEMAND_QUANTITY_MIN,
  LOST_DEMAND_REASONS,
  type LostDemandRecordRequest,
  type LostDemandRecordResponse,
  type LostDemandSubject,
} from '../../shared/lost-demand/types.js';
import { UUID_ANYCASE_RE, closed } from '../ipc/validation.js';
import type { OperatorSessionRecord } from '../operator/session-manager.js';
import type { LostDemandScope, LostDemandStore } from './event-store.js';

/** A raw description longer than this is refused before the screen runs (bounded work). */
const RAW_DESCRIPTION_MAX = 240;

const SUBJECT_FIELD = {
  product: 'product_id',
  barcode: 'barcode',
  text: 'description',
} as const;

type ParseResult =
  | { readonly ok: true; readonly request: LostDemandRecordRequest }
  | { readonly ok: false; readonly reason: 'invalid_request' | 'pii_suspected' | 'too_short' };

const INVALID = { ok: false, reason: 'invalid_request' } as const;

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function subjectOf(
  kind: LostDemandSubject['item_kind'],
  value: unknown,
): LostDemandSubject | ParseResult {
  if (typeof value !== 'string') return INVALID;
  if (kind === 'product') {
    return UUID_ANYCASE_RE.test(value)
      ? { item_kind: 'product', product_id: value.toLowerCase() }
      : INVALID;
  }
  if (kind === 'barcode') {
    const barcode = value.trim();
    if (barcode.length === 0 || barcode.length > LOST_DEMAND_BARCODE_MAX) return INVALID;
    return hasControl(barcode) ? INVALID : { item_kind: 'barcode', barcode };
  }
  if (value.length > RAW_DESCRIPTION_MAX) return { ok: false, reason: 'pii_suspected' };
  const verdict = checkDescription(value);
  if (!verdict.ok) {
    return { ok: false, reason: verdict.rule === 'too_short' ? 'too_short' : 'pii_suspected' };
  }
  return { item_kind: 'text', description: verdict.value };
}

/** The validated request, or why it is refused. Pure. */
export function parseLostDemandRequest(raw: unknown): ParseResult {
  const kind =
    typeof raw === 'object' && raw !== null
      ? (raw as Record<string, unknown>)['item_kind']
      : undefined;
  if (!isOneOf(LOST_DEMAND_ITEM_KINDS, kind)) return INVALID;
  const field = SUBJECT_FIELD[kind];
  if (!closed(raw, ['reason', 'item_kind', 'quantity', field])) return INVALID;
  if (!isOneOf(LOST_DEMAND_REASONS, raw['reason'])) return INVALID;
  const quantity = raw['quantity'];
  if (
    typeof quantity !== 'number' ||
    !Number.isInteger(quantity) ||
    quantity < LOST_DEMAND_QUANTITY_MIN ||
    quantity > LOST_DEMAND_QUANTITY_MAX
  )
    return INVALID;
  const subject = subjectOf(kind, raw[field]);
  if ('ok' in subject) return subject;
  return { ok: true, request: { ...subject, reason: raw['reason'], quantity } };
}

/** The session fields the cashier attribution reads (main-only). */
type CashierSessionFields = Pick<OperatorSessionRecord, 'role' | 'admission_id' | 'user_id'>;

/**
 * RT-1845: the admitted cashier of a session, lower-cased, or null. Only a cashier session holding a server
 * admission (`admission_id`) counts, since Backend-Core accepts the claim only against an admission it recorded; an
 * offline cashier sign-in, a manager and an admin keep the envelope path (null).
 */
export function admittedCashierOf(record: CashierSessionFields | null): string | null {
  if (record === null || record.role !== 'cashier') return null;
  const userId = record.user_id ?? '';
  if ((record.admission_id ?? '').length === 0 || !UUID_ANYCASE_RE.test(userId)) return null;
  return userId.toLowerCase();
}

export interface LostDemandRecorderDeps {
  readonly store: Pick<LostDemandStore, 'enqueue'>;
  /** The current pairing scope, or null when unpaired. */
  readonly scope: () => Promise<LostDemandScope | null>;
  readonly now: () => Date;
  /** RT-1845: the current admitted cashier's `users.id` (lower-case), or null (envelope path). */
  readonly cashierUserId: () => string | null;
  /** Mints the event key (UUIDv7 in production). */
  readonly mintId: () => string;
  readonly onError: (err: unknown) => void;
}

export type LostDemandRecorder = (raw: unknown) => Promise<LostDemandRecordResponse>;

export function createLostDemandRecorder(deps: LostDemandRecorderDeps): LostDemandRecorder {
  return async (raw) => {
    const parsed = parseLostDemandRequest(raw);
    if (!parsed.ok) return { kind: 'refused', reason: parsed.reason };
    try {
      const scope = await deps.scope();
      if (scope === null) return { kind: 'refused', reason: 'failed' };
      const { reason, quantity, ...subject } = parsed.request;
      const at = deps.now().toISOString();
      deps.store.enqueue({
        clientEventId: deps.mintId(),
        scope,
        subject,
        reason,
        quantity,
        businessDay: businessDayOf(at),
        at,
        cashierUserId: deps.cashierUserId(),
      });
      return { kind: 'recorded' };
    } catch (err: unknown) {
      deps.onError(err);
      return { kind: 'refused', reason: 'failed' };
    }
  };
}
