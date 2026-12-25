/**
 * What a write-off is worth, whether it may pass, and the record it leaves: Jira RTV-28.
 *
 * Shared by the manual movement, the immediate count and the requests, on the caller's tenant client after the locks of
 * `write-off-locks.ts`. The rule itself is in `write-off-limit.rules.ts`.
 */
import { ConflictException } from '@nestjs/common';
import type { InventoryStatus } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import { readStoreProductPrices, type SellPathPricingPort } from '../../catalog';
import { storeDeciders, type StoreDecider } from '../../memberships';
import {
  approverRefusal,
  valueOf,
  valueText,
  writeOffLimitOf,
  writeOffValue,
  type ApprovalCause,
  type ApprovalSubject,
  type ApproverRefusal,
  type WriteOffLimit,
  type WriteOffValue,
  type RequestKind,
} from './write-off-limit.rules';

/** Contract `WriteOffLimitValue`. */
export interface LimitBody {
  readonly mode: 'limit' | 'none';
  readonly limitAmount: string | null;
}

export function limitBody(limit: WriteOffLimit): LimitBody {
  return limit.mode === 'none'
    ? { mode: 'none', limitAmount: null }
    : { mode: 'limit', limitAmount: valueText(limit.amount, 4) };
}

export async function readWriteOffLimit(client: PoolClient, tenantId: string): Promise<WriteOffLimit> {
  const r = await client.query<{ mode: string | null; amount: string | null }>(
    `SELECT write_off_limit_mode AS mode, write_off_limit_amount::text AS amount
       FROM tenant_inventory_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return writeOffLimitOf(r.rows[0]);
}

/** One line's value with the price it was worked out from. */
export interface ValuedLine {
  readonly price: { readonly amount: string; readonly currencyCode: string } | null;
  readonly value: WriteOffValue;
}

/** The current value of each line, in order. With no pricing port every price is unknown, never "no check". */
export async function valueLines(
  client: PoolClient,
  pricing: SellPathPricingPort | null,
  at: { readonly tenantId: string; readonly storeId: string },
  lines: ReadonlyArray<{ readonly tenantProductRef: string | null; readonly quantity: string; readonly stockingUnit: string }>,
): Promise<ValuedLine[]> {
  const productIds = lines.flatMap((l) => (l.tenantProductRef === null ? [] : [l.tenantProductRef]));
  const prices = pricing === null ? null : await readStoreProductPrices(client, pricing, { ...at, productIds });
  return lines.map((line) => {
    const found = line.tenantProductRef === null ? null : (prices?.get(line.tenantProductRef.toLowerCase()) ?? null);
    const price = found === null ? null : { amount: found.price, currencyCode: found.currencyCode };
    return { price, value: writeOffValue({ ...line, price }) };
  });
}

/**
 * What this person wrote off, returned to a supplier or closed short at the store without approval in the last 24 hours, by
 * the server's clock.
 */
export async function recentUnapprovedTotal(
  client: PoolClient,
  who: { readonly tenantId: string; readonly storeId: string; readonly userId: string },
): Promise<bigint> {
  const r = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(line_value), 0)::text AS total
       FROM (SELECT line_value FROM write_off_records
              WHERE tenant_id = $1 AND store_id = $2 AND recorded_by = $3 AND approved_by IS NULL
                AND created_at > now() - interval '24 hours'
             UNION ALL
             SELECT l.line_value FROM write_off_requests r JOIN write_off_request_lines l ON l.request_id = r.id
              WHERE r.tenant_id = $1 AND r.store_id = $2 AND r.created_by = $3 AND r.state = 'recorded'
                AND r.kind <> 'write_off' AND r.created_at > now() - interval '24 hours') recent`,
    [who.tenantId, who.storeId, who.userId],
  );
  return valueOf(r.rows[0]?.total ?? '0');
}

/** Why `approverId` may not approve the request at this store, or null. */
export function refusalFor(subject: ApprovalSubject, approverId: string, deciders: readonly StoreDecider[]): ApproverRefusal | null {
  return approverRefusal(subject, {
    recorderRole: roleOf(deciders, subject.recorderId),
    approverId,
    approverRole: roleOf(
      deciders.filter((d) => d.reachesStore),
      approverId,
    ),
  });
}

/** True when somebody could approve this now, by the same rule the approval uses. */
export function someoneElseCanApprove(subject: ApprovalSubject, deciders: readonly StoreDecider[]): boolean {
  return deciders.some((d) => refusalFor(subject, d.userId, deciders) === null);
}

export function roleOf(deciders: ReadonlyArray<Pick<StoreDecider, 'userId' | 'roleCode'>>, userId: string): string | null {
  return deciders.find((d) => d.userId === userId.toLowerCase())?.roleCode ?? null;
}

export type ApprovalRoute = 'write_off_request' | 'count_session' | 'short_close_request';

/** What each route's 409 says: what it is about, and where to send it when somebody else can approve it. */
const REFUSAL_WORDS: Readonly<Record<ApprovalRoute, { readonly what: string; readonly next: string }>> = {
  write_off_request: { what: 'write-off', next: 'Send it as a write-off request.' },
  count_session: { what: 'write-off', next: 'Count it in a Count Session.' },
  short_close_request: { what: 'short close', next: 'Send it as a short close request.' },
};

/** 409 `adjustment_approval_required`: nothing is written, and the body says what to do next. */
export async function refuseWithoutApproval(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly storeId: string;
    readonly userId: string;
    readonly cause: ApprovalCause;
    readonly limit: WriteOffLimit;
    readonly statuses: readonly InventoryStatus[];
    readonly route: ApprovalRoute;
    /** The count's shortage, as a positive quantity. */
    readonly shortage?: string;
    /** `write_off` unless the route is for another kind of request. */
    readonly kind?: RequestKind;
    /** Whoever dispatched a transfer never approves its short close. */
    readonly barredApproverId?: string | null;
  },
): Promise<never> {
  const storeId = input.storeId.toLowerCase();
  const deciders = (await storeDeciders(client, input.tenantId, [storeId])).get(storeId) ?? [];
  const canBeApproved = someoneElseCanApprove(
    {
      kind: input.kind ?? 'write_off',
      recorderId: input.userId,
      barredApproverId: input.barredApproverId ?? null,
      statuses: input.statuses,
    },
    deciders,
  );
  const words = REFUSAL_WORDS[input.route];
  const next =
    input.route === 'count_session' || canBeApproved
      ? words.next
      : 'No other person can approve it now: the owner can add one, or change the limit.';
  throw new ConflictException({
    code: 'adjustment_approval_required',
    message: `This ${words.what} needs a second person. ${next}`,
    details: {
      cause: input.cause,
      limit: limitBody(input.limit),
      route: input.route,
      someoneElseCanApprove: canBeApproved,
      ...(input.shortage === undefined ? {} : { shortage: input.shortage }),
    },
  });
}

/** Where a record came from (CHECK `write_off_records_shape`). */
type WriteOffSource =
  | { readonly kind: 'manual'; readonly reason: string }
  | {
      readonly kind: 'request';
      readonly reason: string;
      readonly requestId: string;
      readonly lineNo: number;
      readonly approvedBy: string | null;
    }
  | { readonly kind: 'count'; readonly stockCountId: string };

export interface WriteOffRecord {
  readonly movementId: string;
  readonly tenantId: string;
  readonly storeId: string;
  readonly recordedBy: string;
  readonly limit: WriteOffLimit;
  readonly valued: ValuedLine;
  readonly source: WriteOffSource;
}

/** The evidence of one line that lowered stock, in the movement's transaction. */
export async function recordWriteOff(client: PoolClient, record: WriteOffRecord): Promise<void> {
  const { source, valued } = record;
  const limit = limitBody(record.limit);
  const request = source.kind === 'request' ? source : null;
  await client.query(
    `INSERT INTO write_off_records
       (movement_id, tenant_id, store_id, source, request_id, request_line_no, stock_count_id, reason, recorded_by,
        approved_by, limit_mode, limit_amount, unit_price, currency_code, line_value, unknown_value_cause)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::numeric, $13::numeric, $14, $15::numeric, $16)`,
    [
      record.movementId,
      record.tenantId,
      record.storeId,
      source.kind,
      request?.requestId ?? null,
      request?.lineNo ?? null,
      source.kind === 'count' ? source.stockCountId : null,
      source.kind === 'count' ? null : source.reason,
      record.recordedBy,
      request?.approvedBy ?? null,
      limit.mode,
      limit.limitAmount,
      valued.price?.amount ?? null,
      valued.price?.currencyCode ?? null,
      valued.value.known ? valueText(valued.value.value) : null,
      valued.value.known ? null : valued.value.cause,
    ],
  );
}
