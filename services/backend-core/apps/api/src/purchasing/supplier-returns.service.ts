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
 * without an intent); once posting is switched off again, a posted receipt is 422 `posting_off`. Goods leave at the receipt line's cost; the debit note goes against the invoice that billed the
 * receipt, when there is one. ERPNext gets the return only after every payment of that invoice recorded before it has its
 * final outcome (RTV-42), so a return never lowers an invoice under a payment that is still on its way.
 */
import { Injectable } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';
import { z } from 'zod';

import { addPostingWaits } from '../erp-sync';
import type { ReturnRefusal } from '../inventory';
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
  beforeBooksStart,
} from './purchasing.base';
import { isCarried, isOlder, readBooksDates, type BooksDates } from './books-dates';
import { CURRENCY_SCALE, QUANTITY_SCALE, COST_SCALE, fromScaled, lineCostOf, toScaled } from './purchasing.money';
import { returnBody } from './purchasing.projection';
import { loadReceiptLines, loadSupplier, lockReceipts, type ReceiptLineRow, type ReceiptRow } from './purchasing.store';
import { paymentIntentsOfInvoice } from './supplier-balance.store';
import { loadInvoice, lockInvoices } from './supplier-invoices.store';
import {
  freezeReturnWarehouse,
  insertReturn,
  insertReturnLines,
  listReturns,
  loadReturn,
  loadReturnLines,
  type ReturnReason,
  type ReturnRow,
} from './supplier-returns.store';

type ReturnLineInput = { readonly receiptLineRef: string; readonly quantity: string };

export interface CreateReturnInput {
  readonly receiptId: string;
  readonly businessDate: string;
  readonly reason: ReturnReason;
  readonly note?: string | undefined;
  readonly lines: readonly ReturnLineInput[];
}

const ReturnToken = recordedAtToken('returns', { s: z.string() });

/** A requested return line against its receipt line, at the stored scales. */
export interface ReturnDraft {
  readonly line: ReceiptLineRow;
  readonly quantity: string;
  readonly lineCost: bigint;
}

/** A quantity to return of one receipt line, at the stock ledger's scale. */
export interface ScaledLine {
  readonly ref: string;
  readonly quantity: bigint;
}

/** A receipt that goods go back from, locked together with the invoice that bills it. */
export interface OpenReceipt {
  readonly receipt: ReceiptRow;
  readonly lines: ReadonlyMap<string, ReceiptLineRow>;
  /** Why nothing of it can be returned now, or null. */
  readonly refusal: ReturnRefusal | null;
}

/** What is recorded, and in whose name. */
export interface ReturnRecord {
  readonly tenantId: string;
  readonly returnId: string;
  /** Whoever recorded the return, or asked for it. */
  readonly recordedBy: string;
  /** Whoever made it happen: the second person when it waited for one. */
  readonly actorId: string;
  readonly auditRequestId: string | null;
  readonly businessDate: string;
  readonly reason: ReturnReason;
  readonly note: string | null;
  readonly postingOn: boolean;
}

const REFUSAL_MESSAGE: Readonly<Record<ReturnRefusal, string>> = {
  supplier_inactive: 'The supplier is inactive.',
  posting_off: 'The receipt is in ERPNext and purchase posting is switched off, so ERPNext would never hear of this return.',
  receipt_not_posted: 'The receipt is not posted yet.',
  return_exceeds_received: 'A quantity is above what is left to return on its receipt line.',
};

export const returnRefused = (code: ReturnRefusal): Error => unprocessable(code, REFUSAL_MESSAGE[code]);

/** Why nothing of a receipt can be returned now, or null. */
export function receiptRefusal(input: {
  readonly supplierActive: boolean;
  readonly postingStatusId: string | null;
  readonly postingState: { status: string } | undefined;
  readonly postingOn: boolean;
  /** RTV-127: the receipt enters through the opening; the date rules below decide, not its posting. */
  readonly carried?: boolean;
}): ReturnRefusal | null {
  if (!input.supplierActive) return 'supplier_inactive';
  if (input.carried === true) return null;
  if (input.postingStatusId !== null && !input.postingOn) return 'posting_off';
  return isSettled(input.postingStatusId, input.postingState, input.postingOn) ? null : 'receipt_not_posted';
}

/**
 * RTV-127: what a return's date may not be. The opening holds the time before the books start, and returns of goods
 * bought before it wait for an accountant's answer. While posting is on, ERPNext refuses a return dated before the
 * receipt or the bill it corrects (RTV-31).
 */
export function checkReturnDate(
  dates: BooksDates,
  receipt: ReceiptRow,
  invoiceDate: string | null,
  businessDate: string,
  postingOn: boolean,
): void {
  if (dates.submitted && isOlder(dates, businessDate)) throw beforeBooksStart(dates.start!);
  if (isCarried(dates, receipt) && (dates.submitted || !isOlder(dates, businessDate))) {
    throw unprocessable(
      'return_of_older_goods',
      `These goods were bought before the books started on ${dates.start}. Returning them after that is not supported yet.`,
    );
  }
  if (postingOn && (businessDate < receipt.business_date || (invoiceDate !== null && businessDate < invoiceDate))) {
    throw unprocessable('return_before_document', 'A return cannot be dated before its receipt or its supplier invoice.');
  }
}

/** The request checks that need no read: unique receipt lines and quantities at the stock ledger's scale. */
export function scaledLines(input: { readonly lines: readonly ReturnLineInput[] }): ScaledLine[] {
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
      async (client, limit, scope) => {
        await this.liveStore(client, caller, store, scope);
        return listReturns(client, { storeId: store, after: after && { recordedAt: after.k, id: after.id }, limit });
      },
      (client, page) => this.bodies(client, page),
      (last) => ({ l: 'returns', s: store, k: last.recorded_at, id: last.id }),
    );
  }

  /** One recorded return, as the contract's `SupplierReturn`. */
  async body(client: PoolClient, returnId: string): Promise<Body> {
    return (await this.bodies(client, [(await loadReturn(client, returnId))!]))[0]!;
  }

  /** Lock the receipt and the invoice that bills it, and read what a return is checked against. Null when there is none. */
  async openReceipt(client: PoolClient, tenantId: string, receiptId: string, postingOn: boolean): Promise<OpenReceipt | null> {
    const [receipt] = await lockReceipts(client, [receiptId.toLowerCase()]);
    const supplier = receipt === undefined ? null : await loadSupplier(client, receipt.supplier_id);
    if (receipt === undefined || supplier === null) return null;
    // A payment of the invoice and a return against it are recorded one after the other (RTV-42).
    if (receipt.invoice_id !== null) await lockInvoices(client, [receipt.invoice_id]);
    const states = await this.postingStates(client, [receipt.posting_status_id]);
    return {
      receipt,
      lines: new Map((await loadReceiptLines(client, [receipt.id])).map((l) => [l.id, l])),
      refusal: receiptRefusal({
        supplierActive: supplier.active,
        postingStatusId: receipt.posting_status_id,
        postingState: receipt.posting_status_id === null ? undefined : states.get(receipt.posting_status_id),
        postingOn,
        carried: isCarried(await readBooksDates(client, tenantId), receipt),
      }),
    };
  }

  /**
   * Each requested line against its line of the receipt (404 when it has none), or null when one is above what is left to
   * return. `waiting` holds what other requests already want to return, by receipt line.
   */
  drafts(open: OpenReceipt, requested: readonly ScaledLine[], waiting: ReadonlyMap<string, bigint> = new Map()): ReturnDraft[] | null {
    const drafts: ReturnDraft[] = [];
    for (const { ref, quantity } of requested) {
      const line = open.lines.get(ref);
      if (line === undefined) throw notFound();
      const left = toScaled(line.quantity, QUANTITY_SCALE)! - toScaled(line.returned_quantity, QUANTITY_SCALE)! - (waiting.get(ref) ?? 0n);
      if (quantity > left) return null;
      drafts.push({ line, quantity: fromScaled(quantity, QUANTITY_SCALE), lineCost: lineCostOf(quantity, toScaled(line.unit_cost, COST_SCALE)!) });
    }
    return drafts;
  }

  /** Record a checked return in the caller's transaction, under the lock of its receipt. */
  async record(client: PoolClient, receipt: ReceiptRow, drafts: readonly ReturnDraft[], entry: ReturnRecord): Promise<void> {
    const { tenantId, returnId, recordedBy, postingOn } = entry;
    const dates = await readBooksDates(client, tenantId);
    const invoice = receipt.invoice_id === null ? null : await loadInvoice(client, receipt.invoice_id);
    checkReturnDate(dates, receipt, invoice?.invoice_date ?? null, entry.businessDate, postingOn);
    // A return dated before the books never gets an intent: the opening is what is left after it.
    const on = postingOn && !isOlder(dates, entry.businessDate);
    await insertReturn(client, {
      id: returnId,
      tenantId,
      receipt,
      businessDate: entry.businessDate,
      reason: entry.reason,
      note: entry.note,
      totalCost: totalCostOf(drafts),
      createdBy: recordedBy,
    });
    const movementIds = await this.moveGoods(client, { tenantId, userId: recordedBy }, receipt.store_id, 'purchase_return', returnId, drafts.map((d) => ({
      tenantProductRef: d.line.tenant_product_ref,
      quantity: d.quantity,
      stockingUnit: d.line.stocking_unit,
    })));
    await insertReturnLines(
      client,
      tenantId,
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
    if (on) {
      if (receipt.erpnext_warehouse_ref === null) throw unprocessable('item_not_mapped', 'The returned receipt has no frozen ERPNext references.');
      await freezeReturnWarehouse(client, returnId, receipt.erpnext_warehouse_ref);
      const intentId = await this.emitPosting(client, tenantId, { kind: 'purchase_return', id: returnId, storeId: receipt.store_id }, movementIds);
      if (receipt.invoice_id !== null) {
        await addPostingWaits(client, tenantId, intentId, await paymentIntentsOfInvoice(client, receipt.invoice_id));
      }
    }
    await this.audit(client, { tenantId, userId: entry.actorId, requestId: entry.auditRequestId }, {
      action: 'purchasing.supplier_return.recorded',
      targetType: 'supplier_return',
      targetId: returnId,
      storeId: receipt.store_id,
      metadata: {
        return_id: returnId,
        receipt_id: receipt.id,
        reason: entry.reason,
        line_count: drafts.length,
        posting: on ? 'pending' : 'not_enabled',
        ...(entry.actorId === recordedBy ? {} : { recorded_by: recordedBy }),
      },
    });
  }
}

/** The cost of the returned goods, at the currency scale. */
export function totalCostOf(drafts: ReadonlyArray<Pick<ReturnDraft, 'lineCost'>>): string {
  return fromScaled(
    drafts.reduce((sum, d) => sum + d.lineCost, 0n),
    CURRENCY_SCALE,
  );
}
