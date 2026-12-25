/**
 * Recording an approval request of any kind: Jira RTV-28, RTV-46.
 *
 * A manual write-off, a return to a supplier and a transfer closed short share one limit, one 24-hour total per person and
 * store, and one waiting list. The caller takes the locks of `write-off-locks.ts`, resolves its lines and writes the effect
 * itself when the request comes back `recorded`. Everything runs on the caller's tenant client, in its transaction.
 */
import { NotFoundException } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';

import type { SellPathPricingPort } from '../../catalog';
import { isSessionPlatformAdminContext, type MembershipRepository, type ResolvedContext } from '../../context';
import { writeAudit } from '../position-events/position-event.writer';
import { limitBody, readWriteOffLimit, recentUnapprovedTotal, valueLines, type ValuedLine } from './write-off-evidence';
import {
  approvalNeeded,
  isSenior,
  mayRecord,
  valueText,
  type ApprovalCause,
  type RequestKind,
  type WriteOffLimit,
} from './write-off-limit.rules';
import { lockLiveStore, lockRecorder, lockTenantSetting } from './write-off-locks';
import { insertRequest, type LineRow, type NewLine } from './write-off-request.store';

export interface RequestCaller {
  readonly tenantId: string;
  readonly userId: string;
  readonly context: ResolvedContext;
}

/** One person acting at one store. */
export interface RequestActor {
  readonly tenantId: string;
  readonly storeId: string;
  readonly userId: string;
}

/** A line after its defaults and references were resolved, before it is valued. */
export type RequestedLine = Omit<NewLine, 'unitPrice' | 'currencyCode' | 'lineValue' | 'unknownValueCause'>;

export interface RecordedRequest {
  readonly requestId: string;
  /** `recorded`: the limit lets it pass, and the caller writes the effect now. `pending`: it waits for a second person. */
  readonly state: 'recorded' | 'pending';
  readonly limit: WriteOffLimit;
  /** Why it waits; null when it was recorded. */
  readonly cause: ApprovalCause | null;
}

/** The first locks of a request at a live store: the tenant's limit, the store and the person, in that order. */
export async function lockRequestGates(client: PoolClient, who: RequestActor): Promise<void> {
  await lockTenantSetting(client, who.tenantId, 'shared');
  await lockLiveStore(client, who.storeId);
  await lockRecorder(client, who);
}

/** 404 when the caller's membership, role or access to the store ended after the request arrived. */
export async function assertStillReachesStore(
  client: PoolClient,
  memberships: MembershipRepository,
  caller: RequestCaller,
  storeId: string,
): Promise<void> {
  if (isSessionPlatformAdminContext(caller.context)) return;
  const { tenantId, userId } = caller;
  const membership = await memberships.findActiveMembership(userId, tenantId, client);
  const reaches =
    membership !== null &&
    mayRecord(await memberships.findRoleCodeForUserInTenant(userId, tenantId, client)) &&
    (await memberships.canAccessStore(membership.membershipId, tenantId, storeId, membership.storeAccessKind, client));
  if (!reaches) throw new NotFoundException('Not Found');
}

/** Goods at the store's primary location, `sellable`, as request lines. Without `occurredAt` they leave now. */
export async function linesAtPrimary(
  client: PoolClient,
  storeId: string,
  goods: ReadonlyArray<
    Pick<RequestedLine, 'lineNo' | 'kind' | 'tenantProductRef' | 'trackingIdentityId' | 'quantity' | 'stockingUnit' | 'reason'> & {
      readonly occurredAt?: Date;
    }
  >,
): Promise<RequestedLine[]> {
  const r = await client.query<{ id: string; now: Date }>(
    `SELECT id::text AS id, now() AS now FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`,
    [storeId],
  );
  const primary = r.rows[0];
  if (primary === undefined) throw new Error('approval request: the store has no primary location');
  return goods.map(({ occurredAt = primary.now, ...line }) => ({
    ...line,
    stockLocationId: primary.id,
    inventoryStatus: 'sellable',
    occurredAt: occurredAt.toISOString(),
  }));
}

/** Value the lines, let the limit decide, and store the request with its audit row. */
export async function recordRequest(
  client: PoolClient,
  deps: { readonly memberships: MembershipRepository; readonly pricing: SellPathPricingPort | null },
  who: RequestActor,
  request: {
    readonly kind: RequestKind;
    readonly note: string | null;
    readonly lines: readonly RequestedLine[];
    readonly replacesRequestId?: string | null;
    readonly barredApproverId?: string | null;
  },
): Promise<RecordedRequest> {
  const { kind, lines, replacesRequestId = null, barredApproverId = null } = request;
  const limit = await readWriteOffLimit(client, who.tenantId);
  const valued = await valueLines(client, deps.pricing, who, lines);
  const cause = approvalNeeded({
    kind,
    limit,
    lines: lines.map((line, i) => ({ value: valued[i]!.value, status: line.inventoryStatus })),
    recentTotal: await recentUnapprovedTotal(client, who),
    recorderIsSenior: isSenior(await deps.memberships.findRoleCodeForUserInTenant(who.userId, who.tenantId, client)),
  });
  const { mode: limitMode, limitAmount } = limitBody(limit);
  const requestId = newId();
  const state = cause === null ? 'recorded' : 'pending';
  await insertRequest(
    client,
    {
      id: requestId,
      kind,
      tenantId: who.tenantId,
      storeId: who.storeId,
      state,
      note: request.note,
      createdBy: who.userId,
      approvalCause: cause,
      limitMode,
      limitAmount,
      replacesRequestId,
      barredApproverId,
    },
    lines.map((line, i) => ({ ...line, ...valueColumns(valued[i]!) })),
  );
  await auditRequest(client, who, requestId, 'create', { kind, state, cause, lineCount: lines.length, replacesRequestId });
  return { requestId, state, limit, cause };
}

function valueColumns({ price, value }: ValuedLine): Pick<LineRow, 'unitPrice' | 'currencyCode' | 'lineValue' | 'unknownValueCause'> {
  return {
    unitPrice: price?.amount ?? null,
    currencyCode: price?.currencyCode ?? null,
    lineValue: value.known ? valueText(value.value) : null,
    unknownValueCause: value.known ? null : value.cause,
  };
}

/** The audit row of one command on a request, in the command's transaction. */
export function auditRequest(
  client: PoolClient,
  who: RequestActor,
  requestId: string,
  command: 'create' | 'approve' | 'reject' | 'cancel',
  metadata: Record<string, unknown>,
): Promise<void> {
  return writeAudit(client, {
    tenantId: who.tenantId,
    userId: who.userId,
    action: `inventory.write_off_request.${command}`,
    targetType: 'write_off_request',
    targetId: requestId,
    metadata: { storeId: who.storeId, ...metadata },
  });
}
