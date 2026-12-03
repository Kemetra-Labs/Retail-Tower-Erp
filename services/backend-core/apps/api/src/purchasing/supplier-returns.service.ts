/**
 * SupplierReturnService — Jira RT-1691 (W10 I-10b): returns to a supplier of console-purchasing.openapi.yaml (RT-1690).
 *
 * Recording is ONE transaction: the return and its lines (each raising its receipt line's returned quantity), one
 * `outbound` stock movement per line at the receipt's store (`event_type = purchase_return`, at the receipt line's unit),
 * the audit row and, when purchase posting is on for the tenant, the `purchase_return` posting intent over the frozen
 * body with the effects linked to it. The receipt is locked first, so two returns cannot exceed what was received. A 4xx
 * writes nothing.
 *
 * The receipt must be of the store and posted (or, while purchase posting is still off for the tenant, recorded
 * without an intent). Goods leave at the receipt line's cost; the debit note goes against the invoice that billed the
 * receipt, when there is one.
 */
import { Injectable } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';
import { z } from 'zod';

import { insertPurchasePosting } from '../catalog';
import { linkPurchaseEffects } from '../inventory';
import {
  PurchasingBase,
  badToken,
  groupBy,
  invalid,
  isSettled,
  notFound,
  recordedAtToken,
  unprocessable,
  type Body,
  type PurchasingCaller,
} from './purchasing.base';
import { CURRENCY_SCALE, QUANTITY_SCALE, COST_SCALE, fromScaled, lineCostOf, toScaled } from './purchasing.money';
import {
  PURCHASE_SOURCE_SYSTEM,
  goodsReceiptExternalId,
  purchasePayloadHash,
  purchaseReturnBody,
  supplierInvoiceExternalId,
  supplierReturnExternalId,
} from './purchasing.posting';
import { returnBody } from './purchasing.projection';
import { isFutureBusinessDate, loadReceiptLines, lockReceipts, postingEnabled, type ReceiptLineRow, type ReceiptRow } from './purchasing.store';
import {
  freezeReturnPosting,
  insertReturn,
  insertReturnLines,
  listReturns,
  loadReturn,
  loadReturnLines,
  type ReturnReason,
  type ReturnRow,
} from './supplier-returns.store';

export interface CreateReturnInput {
  readonly receiptId: string;
  readonly businessDate: string;
  readonly reason: ReturnReason;
  readonly note?: string | undefined;
  readonly lines: readonly { readonly receiptLineRef: string; readonly quantity: string }[];
}

const ReturnToken = recordedAtToken('returns', { s: z.string() });

/** A requested return line against its receipt line, at the stored scales. */
interface ReturnDraft {
  readonly line: ReceiptLineRow;
  readonly quantity: string;
  readonly lineCost: bigint;
}

/** The request checks that need no read: unique receipt lines and quantities at the stock ledger's scale. */
function scaledLines(input: CreateReturnInput): { ref: string; quantity: bigint }[] {
  const lines = input.lines.map((l, i) => {
    const quantity = toScaled(l.quantity, QUANTITY_SCALE);
    if (quantity === null) throw invalid(`lines[${i}].quantity has more than ${QUANTITY_SCALE} decimal places.`);
    if (quantity === 0n) throw invalid(`lines[${i}].quantity must be positive.`);
    return { ref: l.receiptLineRef.toLowerCase(), quantity };
  });
  if (new Set(lines.map((l) => l.ref)).size !== lines.length) throw invalid('lines name a receipt line twice.');
  return lines;
}

@Injectable()
export class SupplierReturnService extends PurchasingBase {
  private async bodies(client: PoolClient, rows: readonly ReturnRow[]): Promise<Body[]> {
    const lines = await loadReturnLines(
      client,
      rows.map((r) => r.id),
    );
    const states = await this.postingStates(
      client,
      rows.map((r) => r.posting_status_id),
    );
    const byReturn = groupBy(lines, (l) => l.return_id);
    return rows.map((r) =>
      returnBody(r, byReturn.get(r.id) ?? [], r.posting_status_id === null ? undefined : states.get(r.posting_status_id)),
    );
  }

  async listReturns(caller: PurchasingCaller, storeId: string, query: { pageToken: string | null; pageSize: number | null }): Promise<Body> {
    const store = storeId.toLowerCase();
    const after = this.decodeToken(query.pageToken, ReturnToken);
    if (after !== null && after.s !== store) throw badToken();
    return this.listPage(
      caller,
      query.pageSize,
      async (client, limit) => {
        await this.liveStore(client, caller, store);
        return listReturns(client, { storeId: store, after: after && { recordedAt: after.k, id: after.id }, limit });
      },
      (client, page) => this.bodies(client, page),
      (last) => ({ l: 'returns', s: store, k: last.recorded_at, id: last.id }),
    );
  }

  async createReturn(caller: PurchasingCaller, storeId: string, input: CreateReturnInput): Promise<Body> {
    const store = storeId.toLowerCase();
    const requested = scaledLines(input);
    return this.run(caller, async (client) => {
      const timezone = await this.liveStore(client, caller, store);
      const [receipt] = await lockReceipts(client, [input.receiptId.toLowerCase()]);
      if (receipt === undefined || receipt.store_id !== store) throw notFound();
      if (await isFutureBusinessDate(client, timezone, input.businessDate)) throw invalid('businessDate must not be in the future.');
      const on = await postingEnabled(client, caller.tenantId);
      const states = await this.postingStates(client, [receipt.posting_status_id]);
      const state = receipt.posting_status_id === null ? undefined : states.get(receipt.posting_status_id);
      if (!isSettled(receipt.posting_status_id, state, on)) throw unprocessable('receipt_not_posted', 'The receipt is not posted yet.');
      const drafts = await this.drafts(client, receipt, requested);
      return this.record(client, caller, receipt, input, drafts, on);
    });
  }

  /** Each requested line is a line of the receipt (404 otherwise) and within what is left to return (422). */
  private async drafts(client: PoolClient, receipt: ReceiptRow, requested: readonly { ref: string; quantity: bigint }[]): Promise<ReturnDraft[]> {
    const lines = new Map((await loadReceiptLines(client, [receipt.id])).map((l) => [l.id, l]));
    return requested.map((r) => {
      const line = lines.get(r.ref);
      if (line === undefined) throw notFound();
      const left = toScaled(line.quantity, QUANTITY_SCALE)! - toScaled(line.returned_quantity, QUANTITY_SCALE)!;
      if (r.quantity > left) throw unprocessable('return_exceeds_received', 'A quantity is above what is left to return on its receipt line.');
      return { line, quantity: fromScaled(r.quantity, QUANTITY_SCALE), lineCost: lineCostOf(r.quantity, toScaled(line.unit_cost, COST_SCALE)!) };
    });
  }

  private async record(
    client: PoolClient,
    caller: PurchasingCaller,
    receipt: ReceiptRow,
    input: CreateReturnInput,
    drafts: readonly ReturnDraft[],
    on: boolean,
  ): Promise<Body> {
    const returnId = newId();
    await insertReturn(client, {
      id: returnId,
      tenantId: caller.tenantId,
      receipt,
      businessDate: input.businessDate,
      reason: input.reason,
      note: input.note ?? null,
      totalCost: fromScaled(
        drafts.reduce((sum, d) => sum + d.lineCost, 0n),
        CURRENCY_SCALE,
      ),
      createdBy: caller.userId,
    });
    const movementIds = await this.moveGoods(client, caller, receipt.store_id, 'purchase_return', returnId, drafts.map((d) => ({
      tenantProductRef: d.line.tenant_product_ref,
      quantity: d.quantity,
      stockingUnit: d.line.stocking_unit,
    })));
    await insertReturnLines(
      client,
      caller.tenantId,
      returnId,
      drafts.map((d, i) => ({
        id: newId(),
        lineSeq: i + 1,
        receiptLineId: d.line.id,
        tenantProductRef: d.line.tenant_product_ref,
        productName: d.line.product_name,
        quantity: d.quantity,
        stockingUnit: d.line.stocking_unit,
        unitCost: d.line.unit_cost,
        lineCost: fromScaled(d.lineCost, CURRENCY_SCALE),
        erpnextItemRef: on ? d.line.erpnext_item_ref : null,
        movementId: movementIds[i]!,
      })),
    );
    if (on) await this.emitIntent(client, caller.tenantId, returnId, receipt, movementIds);
    await this.audit(client, caller, {
      action: 'purchasing.supplier_return.recorded',
      targetType: 'supplier_return',
      targetId: returnId,
      storeId: receipt.store_id,
      metadata: {
        return_id: returnId,
        receipt_id: receipt.id,
        reason: input.reason,
        line_count: drafts.length,
        posting: on ? 'pending' : 'not_enabled',
      },
    });
    return (await this.bodies(client, [(await loadReturn(client, returnId))!]))[0]!;
  }

  /** Write the `purchase_return` intent over the frozen body, freeze the receipt's warehouse, link the effects. */
  private async emitIntent(client: PoolClient, tenantId: string, returnId: string, receipt: ReceiptRow, movementIds: readonly string[]): Promise<void> {
    const warehouse = receipt.erpnext_warehouse_ref;
    const head = (await loadReturn(client, returnId))!;
    const lines = await loadReturnLines(client, [returnId]);
    if (warehouse === null || lines.some((l) => l.erpnext_item_ref === null)) {
      throw unprocessable('item_not_mapped', 'The returned receipt has no frozen ERPNext references.');
    }
    const body = purchaseReturnBody({
      returnRef: head.id,
      storeId: head.store_id,
      supplier: { supplierRef: head.supplier_id, name: head.supplier_name, taxRegistrationNumber: head.supplier_tax_registration_number },
      recordedAt: head.recorded_at,
      reason: head.reason,
      receiptExternalId: goodsReceiptExternalId(head.receipt_id),
      invoiceExternalId: head.invoice_id === null ? null : supplierInvoiceExternalId(head.invoice_id),
      warehouseRef: warehouse,
      lines: lines.map((l) => ({
        lineRef: l.id,
        receiptLineRef: l.receipt_line_id,
        erpnextItemRef: l.erpnext_item_ref!,
        quantity: l.quantity,
        unit: l.stocking_unit,
      })),
    });
    const intent = await insertPurchasePosting(client, {
      tenantId,
      storeId: head.store_id,
      kind: 'purchase_return',
      sourceRefId: returnId,
      sourceSystem: PURCHASE_SOURCE_SYSTEM,
      externalId: supplierReturnExternalId(returnId),
      payloadHash: purchasePayloadHash(body),
    });
    await freezeReturnPosting(client, returnId, warehouse, intent.id);
    await linkPurchaseEffects(client, intent.id, movementIds);
  }
}
