/**
 * SupplierPaymentService — Jira RT-1691 (W10 I-10b): supplier payments of console-purchasing.openapi.yaml (RT-1690).
 *
 * Recording is ONE transaction: the payment, its allocations (each raising its invoice's paid amount), the audit row
 * and, when purchase posting is on for the tenant, the `supplier_payment` posting intent over the frozen body. The
 * paid invoices are locked in a fixed order first, so two payments of one invoice cannot over-allocate it. A 4xx
 * writes nothing.
 *
 * An invoice is payable by a payment of its supplier when it is posted (or, while purchase posting is still off for
 * the tenant, recorded without an intent). A deactivated supplier can still be paid what it is owed.
 */
import { Injectable } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';
import { z } from 'zod';

import { insertPurchasePosting } from '../catalog';
import type { StoreScope } from '../context';
import { liveStoreTimezone } from '../stores';
import { tenantCurrencyCode } from '../tenants';
import {
  PurchasingBase,
  badToken,
  invalid,
  isSettled,
  notFound,
  recordedAtToken,
  unprocessable,
  type Body,
  type PurchasingCaller,
} from './purchasing.base';
import { COST_SCALE, fromScaled, toScaled } from './purchasing.money';
import {
  PURCHASE_SOURCE_SYSTEM,
  purchasePayloadHash,
  supplierInvoiceExternalId,
  supplierPaymentBody,
  supplierPaymentExternalId,
} from './purchasing.posting';
import { paymentBody } from './purchasing.projection';
import { isFutureBusinessDate, loadSupplier, postingEnabled } from './purchasing.store';
import {
  insertAllocations,
  insertPayment,
  isFutureAnywhere,
  linkPaymentPosting,
  listPayments,
  loadAllocations,
  loadPayment,
  lockInvoices,
  type PaymentRow,
} from './supplier-invoices.store';

export interface CreatePaymentInput {
  readonly supplierId: string;
  readonly businessDate: string;
  readonly method: 'cash' | 'bank_transfer';
  readonly storeId?: string | undefined;
  readonly amount: string;
  readonly reference?: string | undefined;
  readonly allocations: readonly { readonly invoiceId: string; readonly amount: string }[];
  readonly note?: string | undefined;
}

const PaymentToken = recordedAtToken('payments', { sp: z.string().nullable() });

const amountOf = (value: string): bigint => toScaled(value, COST_SCALE)!;

/** The request checks that need no read: the method's store rule, unique invoices, and allocations summing to `amount`. */
function checkPaymentShape(input: CreatePaymentInput): { invoiceId: string; amount: string }[] {
  if (input.method === 'cash' && input.storeId === undefined) throw invalid('storeId is required for a cash payment.');
  if (input.method === 'bank_transfer' && input.storeId !== undefined) throw invalid('storeId is not allowed for a bank transfer.');
  const allocations = input.allocations.map((a) => ({ invoiceId: a.invoiceId.toLowerCase(), amount: fromScaled(amountOf(a.amount), COST_SCALE) }));
  if (new Set(allocations.map((a) => a.invoiceId)).size !== allocations.length) throw invalid('allocations name an invoice twice.');
  const sum = allocations.reduce((s, a) => s + amountOf(a.amount), 0n);
  if (sum !== amountOf(input.amount)) throw invalid('The allocation amounts must sum exactly to amount.');
  return allocations;
}

@Injectable()
export class SupplierPaymentService extends PurchasingBase {
  private async bodies(client: PoolClient, rows: readonly PaymentRow[]): Promise<Body[]> {
    const allocations = await loadAllocations(
      client,
      rows.map((r) => r.id),
    );
    const states = await this.postingStates(
      client,
      rows.map((r) => r.posting_status_id),
    );
    const byPayment = new Map<string, typeof allocations>();
    for (const a of allocations) byPayment.set(a.payment_id, [...(byPayment.get(a.payment_id) ?? []), a]);
    return rows.map((r) =>
      paymentBody(r, byPayment.get(r.id) ?? [], r.posting_status_id === null ? undefined : states.get(r.posting_status_id)),
    );
  }

  async listPayments(
    caller: PurchasingCaller,
    query: { supplierId: string | null; pageToken: string | null; pageSize: number | null },
  ): Promise<Body> {
    const supplier = query.supplierId?.toLowerCase() ?? null;
    const after = this.decodeToken(query.pageToken, PaymentToken);
    if (after !== null && after.sp !== supplier) throw badToken();
    return this.listPage(
      caller,
      query.pageSize,
      (client, limit) => listPayments(client, { supplierId: supplier, after: after && { recordedAt: after.k, id: after.id }, limit }),
      (client, page) => this.bodies(client, page),
      (last) => ({ l: 'payments', sp: supplier, k: last.recorded_at, id: last.id }),
    );
  }

  async createPayment(caller: PurchasingCaller, input: CreatePaymentInput): Promise<Body> {
    const allocations = checkPaymentShape(input);
    const store = input.storeId?.toLowerCase() ?? null;
    return this.run(caller, async (client) => {
      const { scope } = await this.access(client, caller);
      const supplier = await loadSupplier(client, input.supplierId);
      if (supplier === null) throw notFound();
      await this.checkDate(client, caller, scope, store, input.businessDate);
      const on = await postingEnabled(client, caller.tenantId);
      await this.checkInvoices(client, supplier.id, allocations, on);
      const currency = await tenantCurrencyCode(client, caller.tenantId);
      if (currency === null) throw notFound();

      const paymentId = newId();
      await insertPayment(client, {
        id: paymentId,
        tenantId: caller.tenantId,
        supplier,
        businessDate: input.businessDate,
        method: input.method,
        storeId: store,
        currencyCode: currency,
        amount: fromScaled(amountOf(input.amount), COST_SCALE),
        reference: input.reference ?? null,
        note: input.note ?? null,
        createdBy: caller.userId,
      });
      await insertAllocations(client, caller.tenantId, paymentId, allocations);
      if (on) await this.emitIntent(client, caller.tenantId, paymentId);
      await this.audit(client, caller, {
        action: 'purchasing.supplier_payment.recorded',
        targetType: 'supplier_payment',
        targetId: paymentId,
        storeId: store,
        metadata: {
          payment_id: paymentId,
          supplier_id: supplier.id,
          method: input.method,
          allocation_count: allocations.length,
          posting: on ? 'pending' : 'not_enabled',
        },
      });
      return (await this.bodies(client, [(await loadPayment(client, paymentId))!]))[0]!;
    });
  }

  /** A cash payment's store is in scope and live, and the date not after its today; a bank transfer has no store. */
  private async checkDate(client: PoolClient, caller: PurchasingCaller, scope: StoreScope, store: string | null, date: string): Promise<void> {
    if (store === null) {
      if (await isFutureAnywhere(client, date)) throw invalid('businessDate must not be in the future.');
      return;
    }
    await this.requireStore(client, caller, store, scope);
    const timezone = await liveStoreTimezone(client, caller.tenantId, store);
    if (timezone === null) throw notFound();
    if (await isFutureBusinessDate(client, timezone, date)) throw invalid('businessDate must not be in the future.');
  }

  /** Every paid invoice exists, is the supplier's and settled, and its allocation fits its outstanding amount. */
  private async checkInvoices(
    client: PoolClient,
    supplierId: string,
    allocations: readonly { invoiceId: string; amount: string }[],
    on: boolean,
  ): Promise<void> {
    const invoices = await lockInvoices(
      client,
      allocations.map((a) => a.invoiceId),
    );
    if (invoices.length !== allocations.length) throw notFound();
    const states = await this.postingStates(
      client,
      invoices.map((i) => i.posting_status_id),
    );
    const byId = new Map(invoices.map((i) => [i.id, i]));
    for (const a of allocations) {
      const inv = byId.get(a.invoiceId)!;
      const settled = isSettled(inv.posting_status_id, inv.posting_status_id === null ? undefined : states.get(inv.posting_status_id), on);
      if (inv.supplier_id !== supplierId || !settled) {
        throw unprocessable('invoice_not_payable', 'An invoice is of another supplier or not posted yet.');
      }
      if (amountOf(a.amount) > amountOf(inv.supplier_total) - amountOf(inv.paid_amount)) {
        throw unprocessable('over_allocated', 'An allocation is above the invoice outstanding amount.');
      }
    }
  }

  /** Write the `supplier_payment` intent over the frozen body and link it to the payment. */
  private async emitIntent(client: PoolClient, tenantId: string, paymentId: string): Promise<void> {
    const head = (await loadPayment(client, paymentId))!;
    const allocations = await loadAllocations(client, [paymentId]);
    const body = supplierPaymentBody({
      paymentRef: head.id,
      supplier: { supplierRef: head.supplier_id, name: head.supplier_name, taxRegistrationNumber: head.supplier_tax_registration_number },
      method: head.method,
      storeId: head.store_id,
      reference: head.reference,
      recordedAt: head.recorded_at,
      currencyCode: head.currency_code,
      amount: head.amount,
      allocations: allocations.map((a) => ({ invoiceExternalId: supplierInvoiceExternalId(a.invoice_id), amount: a.amount })),
    });
    const intent = await insertPurchasePosting(client, {
      tenantId,
      storeId: head.store_id,
      kind: 'supplier_payment',
      sourceRefId: paymentId,
      sourceSystem: PURCHASE_SOURCE_SYSTEM,
      externalId: supplierPaymentExternalId(paymentId),
      payloadHash: purchasePayloadHash(body),
    });
    await linkPaymentPosting(client, paymentId, intent.id);
  }
}
