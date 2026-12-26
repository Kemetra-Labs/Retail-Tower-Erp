/**
 * SupplierReturnRequestsService — Jira RTV-46: a return to a supplier that needs a second person (contract
 * `console-purchasing.openapi.yaml`, `consoleRequestSupplierReturn`).
 *
 * Inventory owns the request: the tenant's limit, the waiting list and the decisions. This service says what the return is,
 * whether it is possible, and records it. When the limit lets it pass the return is recorded in the same transaction;
 * otherwise stock, receipt and supplier balance do not change until somebody else approves it, and then everything is
 * checked again under the locks of the receipt and its invoice. The return takes the id of its request.
 *
 * Goods are kept aside until the return is approved. When the supplier already took them, `goodsLeft` says so, and the
 * approved return keeps the date it was given; otherwise it is dated on the day it is approved.
 */
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';

import { SELL_PATH_PRICING_PORT, type SellPathPricingPort } from '../catalog';
import { MembershipRepository } from '../context';
import { PG_POOL } from '../database';
import {
  assertRequesterReachesStore,
  linesAtPrimary,
  liveApprovalRequestIds,
  lockApprovalRequestGates,
  lockRequestedStock,
  recordApprovalRequest,
  type PreparedReturn,
  type RecordedApprovalRequest,
  type SupplierReturnDetails,
  type SupplierReturnRequests,
} from '../inventory';
import { liveStoreTimezone } from '../stores';
import { PurchasingBase, groupBy, invalid, notFound, type Body, type PurchasingCaller } from './purchasing.base';
import { isCarried, isOlder, readBooksDates } from './books-dates';
import { loadInvoice } from './supplier-invoices.store';
import { COST_SCALE, QUANTITY_SCALE, fromScaled, lineCostOf, toScaled } from './purchasing.money';
import { isFutureBusinessDate, isPostingOn } from './purchasing.store';
import {
  insertReturnRequest,
  loadReturnRequest,
  loadReturnRequestFacts,
  loadReturnRequestLines,
  returnRequestIdsOfReceipt,
  startOfStoreDay,
  storeToday,
} from './supplier-return-requests.store';
import {
  SupplierReturnService,
  checkReturnDate, receiptRefusal,
  returnRefused,
  scaledLines,
  totalCostOf,
  type CreateReturnInput,
  type ReturnDraft,
} from './supplier-returns.service';

export interface RequestReturnInput extends CreateReturnInput {
  /** The supplier already has the goods. */
  readonly goodsLeft: boolean;
}

/** Contract `SupplierReturnRequestResult`. */
export interface SupplierReturnRequestResult {
  readonly requestId: string;
  readonly state: 'recorded' | 'pending';
  /** Null while it waits for a second person. */
  readonly returnId: string | null;
}

@Injectable()
export class SupplierReturnRequestsService extends PurchasingBase implements SupplierReturnRequests {
  constructor(
    @Inject(PG_POOL) pool: Pool,
    @Inject(MembershipRepository) memberships: MembershipRepository,
    @Inject(SupplierReturnService) private readonly returns: SupplierReturnService,
    @Inject(SELL_PATH_PRICING_PORT) private readonly pricing: SellPathPricingPort | null,
  ) {
    super(pool, memberships);
  }

  /** Record the return at once when the limit allows it, or send it for approval. */
  async create(caller: PurchasingCaller, storeId: string, input: RequestReturnInput): Promise<SupplierReturnRequestResult> {
    return this.recordOrWait(caller, storeId, input, async (_client, { requestId, state }) => ({
      requestId,
      state,
      returnId: state === 'recorded' ? requestId : null,
    }));
  }

  /**
   * The older route, which only records at once: the same limit, and 409 `adjustment_approval_required` for a return that
   * would have to wait. Nothing is kept of a refused one.
   */
  async createReturn(caller: PurchasingCaller, storeId: string, input: CreateReturnInput): Promise<Body> {
    return this.recordOrWait(caller, storeId, { ...input, goodsLeft: false }, async (client, { requestId, state }) => {
      if (state === 'recorded') return this.returns.body(client, requestId);
      throw new ConflictException({
        code: 'adjustment_approval_required',
        message: 'This return to the supplier needs a second person. Send it as a supplier return request.',
      });
    });
  }

  /** Check and store the request, record the return when it need not wait, and answer by `respond`, in one transaction. */
  private async recordOrWait<T>(
    caller: PurchasingCaller,
    storeId: string,
    input: RequestReturnInput,
    respond: (client: PoolClient, recorded: RecordedApprovalRequest) => Promise<T>,
  ): Promise<T> {
    const { tenantId, userId } = caller;
    const who = { tenantId, userId, storeId: storeId.toLowerCase() };
    const requested = scaledLines(input);
    return this.recordDocument(caller, async (client, on) => {
      await this.requireStore(client, caller, who.storeId);
      await lockApprovalRequestGates(client, who);
      const timezone = await this.liveStore(client, caller, who.storeId);
      const open = await this.returns.openReceipt(client, tenantId, input.receiptId, on);
      if (open === null || open.receipt.store_id !== who.storeId) throw notFound();
      if (await isFutureBusinessDate(client, timezone, input.businessDate)) throw invalid('businessDate must not be in the future.');
      if (open.refusal !== null) throw returnRefused(open.refusal);
      const invoice = open.receipt.invoice_id === null ? null : await loadInvoice(client, open.receipt.invoice_id);
      checkReturnDate(await readBooksDates(client, tenantId), open.receipt, invoice?.invoice_date ?? null, input.businessDate, on);
      const drafts = this.returns.drafts(open, requested, await this.waitingQuantities(client, open.receipt.id));
      if (drafts === null) throw returnRefused('return_exceeds_received');
      await lockRequestedStock(client, who.storeId, drafts.map((d) => d.line.tenant_product_ref));
      // Read again after the last wait: this may take stock out at once.
      await assertRequesterReachesStore(client, this.memberships, caller, who.storeId);

      const leftAt = input.goodsLeft ? await startOfStoreDay(client, timezone, input.businessDate) : undefined;
      const note = input.note ?? null;
      const recorded = await recordApprovalRequest(client, { memberships: this.memberships, pricing: this.pricing }, who, {
        kind: 'supplier_return',
        note,
        lines: await linesAtPrimary(client, who.storeId, stockLines(drafts, input.reason, leftAt)),
      });
      const { requestId, state } = recorded;
      await insertReturnRequest(
        client,
        tenantId,
        {
          request_id: requestId,
          store_id: who.storeId,
          receipt_id: open.receipt.id,
          business_date: input.businessDate,
          reason: input.reason,
          note,
          goods_left: input.goodsLeft,
        },
        drafts.map((d) => ({ receiptLineId: d.line.id, quantity: d.quantity })),
      );
      if (state === 'pending') return respond(client, recorded);
      await this.returns.record(client, open.receipt, drafts, {
        tenantId,
        returnId: requestId,
        recordedBy: userId,
        actorId: userId,
        auditRequestId: caller.requestId,
        businessDate: input.businessDate,
        reason: input.reason,
        note,
        postingOn: on,
      });
      return respond(client, recorded);
    });
  }

  async prepare(client: PoolClient, approval: Parameters<SupplierReturnRequests['prepare']>[1]): Promise<PreparedReturn> {
    const { tenantId, requestId, postingOn } = approval;
    const request = await loadReturnRequest(client, requestId);
    const open = request === null ? null : await this.returns.openReceipt(client, tenantId, request.receipt_id, postingOn);
    if (request === null || open === null) throw new Error('supplier return request: its receipt or supplier is missing');
    const lines = await loadReturnRequestLines(client, [requestId]);
    const drafts = this.returns.drafts(open, lines.map((l) => ({ ref: l.receipt_line_id, quantity: toScaled(l.quantity, QUANTITY_SCALE)! })));
    const write = async (): Promise<void> => {
      if (drafts === null) throw new Error('supplier return request: more than what is left to return');
      await this.returns.record(client, open.receipt, drafts, {
        tenantId,
        returnId: requestId,
        recordedBy: approval.recordedBy,
        actorId: approval.approvedBy,
        auditRequestId: null,
        businessDate: request.goods_left ? request.business_date : await this.today(client, tenantId, request.store_id),
        reason: request.reason,
        note: request.note,
        postingOn,
      });
    };
    return { refusal: open.refusal ?? (drafts === null ? 'return_exceeds_received' : null), write };
  }

  async details(
    client: PoolClient,
    _tenantId: string,
    requestIds: readonly string[],
  ): Promise<ReadonlyMap<string, SupplierReturnDetails>> {
    const lines = groupBy(await loadReturnRequestLines(client, requestIds), (l) => l.request_id);
    return new Map(
      (await loadReturnRequestFacts(client, requestIds)).map((row) => [
        row.request_id,
        {
          receiptId: row.receipt_id,
          supplierId: row.supplier_id,
          supplierName: row.supplier_name,
          invoiceId: row.invoice_id,
          businessDate: row.return_business_date ?? row.business_date,
          reason: row.reason,
          goodsLeft: row.goods_left,
          currencyCode: row.currency_code,
          totalCost: totalCostOf(
            (lines.get(row.request_id) ?? []).map((l) => ({
              lineCost: lineCostOf(toScaled(l.quantity, QUANTITY_SCALE)!, toScaled(l.unit_cost, COST_SCALE)!),
            })),
          ),
          returnId: row.return_id,
        },
      ]),
    );
  }

  async refused(client: PoolClient, tenantId: string, requestIds: readonly string[]): Promise<readonly string[]> {
    const postingOn = await isPostingOn(client, tenantId);
    const facts = await loadReturnRequestFacts(client, requestIds);
    const states = await this.postingStates(client, facts.map((f) => f.receipt_posting_status_id));
    const exceeding = new Set((await loadReturnRequestLines(client, requestIds)).filter((l) => l.exceeds).map((l) => l.request_id));
    // RTV-127: goods bought before the books can only be returned before the opening, with an earlier date.
    const dates = await readBooksDates(client, tenantId);
    return facts
      .filter((f) => {
        const { request_id, supplier_active, receipt_posting_status_id: postingStatusId } = f;
        const postingState = postingStatusId === null ? undefined : states.get(postingStatusId);
        const carried = isCarried(dates, { business_date: f.receipt_business_date, posting_status_id: postingStatusId });
        if (carried && (dates.submitted || !f.goods_left || !isOlder(dates, f.business_date))) return true;
        return (
          exceeding.has(request_id) ||
          receiptRefusal({ supplierActive: supplier_active, postingStatusId, postingState, postingOn, carried }) !== null
        );
      })
      .map((f) => f.request_id);
  }

  /** What the requests that still wait want to return of this receipt, by receipt line. The caller holds the receipt lock. */
  private async waitingQuantities(client: PoolClient, receiptId: string): Promise<ReadonlyMap<string, bigint>> {
    const waiting = await liveApprovalRequestIds(client, await returnRequestIdsOfReceipt(client, receiptId));
    const quantities = new Map<string, bigint>();
    for (const { receipt_line_id: line, quantity } of await loadReturnRequestLines(client, waiting)) {
      quantities.set(line, (quantities.get(line) ?? 0n) + toScaled(quantity, QUANTITY_SCALE)!);
    }
    return quantities;
  }

  private async today(client: PoolClient, tenantId: string, storeId: string): Promise<string> {
    const timezone = await liveStoreTimezone(client, tenantId, storeId);
    if (timezone === null) throw notFound();
    return await storeToday(client, timezone);
  }
}

/** One line per product: a receipt may hold a product twice, and an approver must see one quantity of each. */
function stockLines(drafts: readonly ReturnDraft[], reason: string, occurredAt: Date | undefined) {
  return [...groupBy(drafts, (d) => d.line.tenant_product_ref)].map(([tenantProductRef, own], i) => ({
    lineNo: i + 1,
    kind: 'supplier_return' as const,
    tenantProductRef,
    trackingIdentityId: null,
    quantity: fromScaled(own.reduce((sum, d) => sum + toScaled(d.quantity, QUANTITY_SCALE)!, 0n), QUANTITY_SCALE),
    stockingUnit: own[0]!.line.stocking_unit,
    reason,
    ...(occurredAt === undefined ? {} : { occurredAt }),
  }));
}
