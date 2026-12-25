/**
 * Asking to close a Transfer short: Jira RTV-46 (contract `inventory/inventory.yaml`, `requestTransferShortClose`).
 *
 * Whatever is still on the way is a loss, so it waits for a second person like a write-off. The request belongs to the
 * destination store, where the goods were due. The one who asks or the one who approves is an owner or tenant admin, and
 * whoever dispatched the goods never approves it. Receiving goes on while a request waits; if anything arrives, or the
 * Transfer is closed, the request can no longer be approved.
 *
 * No stock moves, because the goods left the source at dispatch. So there are no stock locks here, and the destination store
 * may have been deleted: nothing else could close such a Transfer.
 */
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { runWithTenantContext } from '@data-pulse-2/db';
import type { Pool, PoolClient } from 'pg';

import { SELL_PATH_PRICING_PORT, type SellPathPricingPort } from '../../catalog';
import { formatQuantity } from '../../common/quantity/decimal-quantity';
import { MembershipRepository } from '../../context';
import { PG_POOL } from '../../database';
import {
  TENANT_WIDE_ROLES,
  assertShipmentTransfersEnabled,
  inScope,
  lockedTransferOr404,
  readAccess,
  readAccessNow,
  requireStoreAuthority,
  toHttp,
  visibleOr404,
  type Access,
} from '../shipment-transfers/shipment-transfer.access';
import { writeTransferClose } from '../shipment-transfers/shipment-transfer.close';
import { TransferRuleError, applyCommand, inTransitOf, planClose } from '../shipment-transfers/shipment-transfer.rules';
import { loadLineRows, loadTransferRow, toQuantities, type LineRow, type TransferRow } from '../shipment-transfers/shipment-transfer.store';
import {
  linesAtPrimary,
  recordRequest,
  type RecordedRequest,
  type RequestActor,
  type RequestCaller,
  type RequestedLine,
} from './approval-request';
import { ApprovalRequestReads } from './approval-request-reads';
import { insertShortCloseRequest, liveShortCloseRequest, transferOfRequest } from './short-close-request.store';
import { mayRecord } from './write-off-limit.rules';
import { lockRecorder } from './write-off-locks';
import type { WriteOffRequestBody } from './write-off-request.projection';

@Injectable()
export class ShortCloseRequestsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Inject(SELL_PATH_PRICING_PORT) private readonly pricing: SellPathPricingPort | null,
    @Inject(ApprovalRequestReads) private readonly reads: ApprovalRequestReads,
  ) {}

  /** Close it short at once when the limit allows it, or send it for approval. */
  async create(caller: RequestCaller, transferId: string, reason: string): Promise<WriteOffRequestBody> {
    const { tenantId, userId } = caller;
    try {
      return await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
        await assertShipmentTransfersEnabled(client, tenantId);
        const seen = visibleOr404(await loadTransferRow(client, transferId, false), await readAccess(client, this.memberships, caller));
        const who = { tenantId, userId, storeId: seen.destination_store_id };
        await lockRecorder(client, who);
        const { transfer, lines } = await lockTransfer(client, transferId);

        // Read after the last wait: a role or a store access that was taken away meanwhile no longer counts.
        const access = await readAccessNow(client, this.memberships, caller);
        visibleOr404(transfer, access);
        assertMayAsk(access, transfer);
        assertOnTheWay(transfer);
        await assertNoLiveRequest(client, transferId);

        const { requestId, state } = await recordShortClose(
          client,
          { memberships: this.memberships, pricing: this.pricing },
          who,
          { transfer, lines, reason },
        );
        if (state === 'pending') assertMayAskFromHere(access, transfer);
        return await this.reads.body(client, caller, transfer.destination_store_id, requestId);
      });
    } catch (err) {
      throw toHttp(err);
    }
  }
}

/** A short close that has to wait is asked for only by somebody with access to the store where the goods were due. */
export function assertMayAskFromHere(access: Access, transfer: TransferRow): void {
  if (inScope(access.scope, transfer.destination_store_id)) return;
  throw new ForbiddenException({
    code: 'short_close_needs_destination',
    message: 'This short close needs a second person, and only somebody with access to the destination store can ask for it.',
  });
}

/**
 * The request of a short close, under the recorder's and the Transfer's locks: stored, and the Transfer closed at once when
 * the limit lets it pass.
 */
export async function recordShortClose(
  client: PoolClient,
  deps: { readonly memberships: MembershipRepository; readonly pricing: SellPathPricingPort | null },
  who: RequestActor,
  close: { readonly transfer: TransferRow; readonly lines: readonly LineRow[]; readonly reason: string },
): Promise<RecordedRequest> {
  const { transfer, lines, reason } = close;
  const recorded = await recordRequest(client, deps, who, {
    kind: 'transfer_short_close',
    note: null,
    barredApproverId: transfer.dispatched_by,
    lines: await requestedLines(client, transfer, lines, reason),
  });
  await insertShortCloseRequest(client, { ...who, requestId: recorded.requestId, transferId: transfer.id });
  if (recorded.state === 'recorded') {
    await writeTransferClose(client, transfer, { plan: planOf(lines, reason), reason, closedBy: who.userId, approvedBy: who.userId });
  }
  return recorded;
}

/** The Transfer of an approved request, locked, and how to close it. The caller has checked that nothing arrived meanwhile. */
export async function lockRequestedClose(
  client: PoolClient,
  approval: { readonly tenantId: string; readonly requestId: string; readonly recordedBy: string; readonly approvedBy: string },
  reason: string,
): Promise<() => Promise<void>> {
  await assertShipmentTransfersEnabled(client, approval.tenantId);
  const { transfer, lines } = await lockTransfer(client, await transferOfRequest(client, approval.requestId));
  return () =>
    writeTransferClose(client, transfer, {
      plan: planOf(lines, reason),
      reason,
      closedBy: approval.recordedBy,
      approvedBy: approval.approvedBy,
    });
}

async function lockTransfer(client: PoolClient, transferId: string): Promise<{ transfer: TransferRow; lines: readonly LineRow[] }> {
  const transfer = await lockedTransferOr404(client, transferId);
  return { transfer, lines: (await loadLineRows(client, [transferId], true)).get(transfer.id) ?? [] };
}

const planOf = (lines: readonly LineRow[], reason: string) => planClose(lines.map(toQuantities), reason);

/** An owner or tenant admin of either store, or a store manager of the destination. */
function assertMayAsk(access: Access, transfer: TransferRow): void {
  if (TENANT_WIDE_ROLES.has(access.role)) return;
  if (!mayRecord(access.role)) throw new NotFoundException('Not Found');
  requireStoreAuthority(access, transfer.destination_store_id, transfer.source_store_id);
}

function assertOnTheWay(transfer: TransferRow): void {
  applyCommand(transfer.state, 'close');
  if (transfer.state === 'received') {
    throw new TransferRuleError('shipment_transfer_not_in_state', 'Everything arrived, so there is nothing to close short.');
  }
}

async function assertNoLiveRequest(client: PoolClient, transferId: string): Promise<void> {
  const requestId = await liveShortCloseRequest(client, transferId);
  if (requestId === undefined) return;
  throw new ConflictException({
    code: 'short_close_already_requested',
    message: 'A request to close this transfer short already waits. Cancel or reject it first.',
    details: { requestId },
  });
}

/** One line per Transfer line with something on the way, under its own number, at the place where the goods were due. */
function requestedLines(
  client: PoolClient,
  transfer: TransferRow,
  lines: readonly LineRow[],
  reason: string,
): Promise<RequestedLine[]> {
  const open = lines.map((line) => ({ line, quantity: inTransitOf(toQuantities(line)) })).filter(({ quantity }) => quantity > 0n);
  return linesAtPrimary(
    client,
    transfer.destination_store_id,
    open.map(({ line, quantity }) => ({
      lineNo: line.line_seq,
      kind: 'short_close',
      tenantProductRef: line.tenant_product_ref,
      trackingIdentityId: line.tracking_identity_id,
      quantity: formatQuantity(quantity),
      stockingUnit: line.stocking_unit,
      reason,
    })),
  );
}
