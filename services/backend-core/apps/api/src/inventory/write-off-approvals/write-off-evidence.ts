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
  type WriteOffLimit,
  type WriteOffValue,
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

/** What this person wrote off at the store without approval in the last 24 hours, by the server's clock. */
export async function recentUnapprovedTotal(
  client: PoolClient,
  who: { readonly tenantId: string; readonly storeId: string; readonly userId: string },
): Promise<bigint> {
  const r = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(line_value), 0)::text AS total
       FROM write_off_records
      WHERE tenant_id = $1 AND store_id = $2 AND recorded_by = $3 AND approved_by IS NULL
        AND created_at > now() - interval '24 hours'`,
    [who.tenantId, who.storeId, who.userId],
  );
  return valueOf(r.rows[0]?.total ?? '0');
}

/** True when somebody else could approve this now, by the same rule the approval uses. */
export function someoneElseCanApprove(
  deciders: readonly StoreDecider[],
  recorderId: string,
  statuses: readonly InventoryStatus[],
): boolean {
  const recorderRole = roleOf(deciders, recorderId);
  return deciders.some(
    (d) =>
      d.reachesStore &&
      approverRefusal({ recorderId, recorderRole, approverId: d.userId, approverRole: d.roleCode, statuses }) === null,
  );
}

export function roleOf(deciders: ReadonlyArray<Pick<StoreDecider, 'userId' | 'roleCode'>>, userId: string): string | null {
  return deciders.find((d) => d.userId === userId.toLowerCase())?.roleCode ?? null;
}

export type ApprovalRoute = 'write_off_request' | 'count_session';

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
  },
): Promise<never> {
  const storeId = input.storeId.toLowerCase();
  const deciders = (await storeDeciders(client, input.tenantId, [storeId])).get(storeId) ?? [];
  const canBeApproved = someoneElseCanApprove(deciders, input.userId, input.statuses);
  const next =
    input.route === 'count_session'
      ? 'Count it in a Count Session.'
      : canBeApproved
        ? 'Send it as a write-off request.'
        : 'No other person can approve it now: the owner can add one, or change the limit.';
  throw new ConflictException({
    code: 'adjustment_approval_required',
    message: `This write-off needs a second person. ${next}`,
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
