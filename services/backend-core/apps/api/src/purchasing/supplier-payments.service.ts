/**
 * SupplierPaymentService — Jira RT-1691 (W10 I-10b): supplier payments of console-purchasing.openapi.yaml (RT-1690).
 *
 * Recording is ONE transaction: the payment, its allocations (each raising its invoice's paid amount), the audit row
 * and, when purchase posting is on for the tenant, the `supplier_payment` posting intent over the frozen body. The
 * paid invoices are locked in a fixed order first, so two payments of one invoice cannot over-allocate it. A 4xx
 * writes nothing.
 *
 * What an invoice still owes comes from ERPNext (RTV-42): an invoice that was sent there is paid only against a reading at
 * most 15 minutes old, up to its available amount. An invoice recorded while purchase posting was off is paid here while
 * posting is still off. A refusal says why, which documents are the problem and what is under way; when the reading is
 * too old a new one is asked for, in a transaction of its own, because the refused payment itself records nothing. A
 * payment may also use supplier credit: allocations less credits is the money paid. A deactivated supplier can still be
 * paid what it is owed.
 */
import { Injectable } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';
import { z } from 'zod';

import type { StoreScope } from '../context';
import { requestSupplierBalanceReading, supplierBalanceReadingState, type SupplierBalanceReadingState } from '../erp-sync';
import { tenantCurrencyCode } from '../tenants';
import { COST_SCALE, CURRENCY_SCALE, atScale, fromScaled, toScaled } from './purchasing.money';
import {
  PurchasingBase,
  badToken,
  groupBy,
  invalid,
  notFound,
  recordedAtToken,
  unprocessable,
  type Body,
  type PurchasingCaller,
  beforeBooksStart,
  olderPurchaseNeedsPosting,
} from './purchasing.base';
import { isOlder, readBooksDates } from './books-dates';
import { MAX_BLOCKING_RETURNS, paymentBody, returnReferenceBody } from './purchasing.projection';
import { isFutureBusinessDate, loadSupplier } from './purchasing.store';
import { invoiceBalances, lockSupplierReturns, returnReferences, supplierCredits, type InvoiceBalanceRow } from './supplier-balance.store';
import {
  insertAllocations,
  insertCredits,
  insertPayment,
  isFutureAnywhere,
  listPayments,
  loadAllocations,
  loadCredits,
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
  /** RTV-42: the supplier credit used, each a return. */
  readonly credits?: readonly { readonly returnId: string; readonly amount: string }[] | undefined;
  readonly note?: string | undefined;
}

const PaymentToken = recordedAtToken('payments', { sp: z.string().nullable() });

const amountOf = (value: string): bigint => toScaled(value, COST_SCALE)!;

interface PaymentParts {
  readonly allocations: readonly { readonly invoiceId: string; readonly amount: string }[];
  readonly credits: readonly { readonly returnId: string; readonly amount: string }[];
}

/** No reading to pay against. It ends the payment's transaction; the caller then asks for a new reading. */
class BalanceUnavailable extends Error {
  constructor(readonly reading: SupplierBalanceReadingState) {
    super('No recent supplier balance reading.');
  }
}

/** The request checks that need no read: the method's store rule, no document twice, and the amounts adding up. */
function checkPaymentShape(input: CreatePaymentInput): PaymentParts {
  if (input.method === 'cash' && input.storeId === undefined) throw invalid('storeId is required for a cash payment.');
  if (input.method === 'bank_transfer' && input.storeId !== undefined) throw invalid('storeId is not allowed for a bank transfer.');
  const allocations = input.allocations.map((a) => ({ invoiceId: a.invoiceId.toLowerCase(), amount: fromScaled(amountOf(a.amount), COST_SCALE) }));
  if (new Set(allocations.map((a) => a.invoiceId)).size !== allocations.length) throw invalid('allocations name an invoice twice.');
  const credits = (input.credits ?? []).map((c) => ({ returnId: c.returnId.toLowerCase(), amount: fromScaled(amountOf(c.amount), COST_SCALE) }));
  if (new Set(credits.map((c) => c.returnId)).size !== credits.length) throw invalid('credits name a return twice.');
  const sum = allocations.reduce((s, a) => s + amountOf(a.amount), 0n) - credits.reduce((s, c) => s + amountOf(c.amount), 0n);
  if (sum !== amountOf(input.amount)) throw invalid('The allocation amounts, less the credit amounts, must sum exactly to amount.');
  return { allocations, credits };
}

/** ERPNext keeps money in the currency's decimals: an amount with more would be rounded there and no longer add up. */
function checkPosted(amount: string, { allocations, credits }: PaymentParts): void {
  const amounts = [amount, ...allocations.map((a) => a.amount), ...credits.map((c) => c.amount)];
  if (amounts.some((a) => atScale(a, CURRENCY_SCALE) === null)) throw invalid(`A payment sent to ERPNext has at most ${CURRENCY_SCALE} decimal places in each amount.`);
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
    const byPayment = groupBy(allocations, (a) => a.payment_id);
    const credits = groupBy(
      await loadCredits(
        client,
        rows.map((r) => r.id),
      ),
      (c) => c.payment_id,
    );
    return rows.map((r) =>
      paymentBody(r, byPayment.get(r.id) ?? [], credits.get(r.id) ?? [], r.posting_status_id === null ? undefined : states.get(r.posting_status_id)),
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
    const parts = checkPaymentShape(input);
    try {
      return await this.record(caller, input, parts);
    } catch (err: unknown) {
      if (!(err instanceof BalanceUnavailable)) throw err;
      throw await this.askForReading(caller, err.reading);
    }
  }

  /** 422 `balance_unavailable`, with the request for a new reading kept although the payment is refused. */
  private askForReading(caller: PurchasingCaller, reading: SupplierBalanceReadingState): Promise<Error> {
    return this.run(caller, async (client) => {
      const currency = await tenantCurrencyCode(client, caller.tenantId);
      if (currency !== null) await requestSupplierBalanceReading(client, caller.tenantId, currency);
      return unprocessable('balance_unavailable', 'There is no recent reading of what is owed in ERPNext. Wait for a new one, then pay again.', {
        reason: reading.problem,
        lastReadingAt: reading.readingAt,
        readingRequested: (await supplierBalanceReadingState(client)).requestedAt !== null,
      });
    });
  }

  private record(caller: PurchasingCaller, input: CreatePaymentInput, { allocations, credits }: PaymentParts): Promise<Body> {
    const store = input.storeId?.toLowerCase() ?? null;
    return this.recordDocument(caller, async (client, on) => {
      if (on) checkPosted(input.amount, { allocations, credits });
      const { scope } = await this.access(client, caller);
      const supplier = await loadSupplier(client, input.supplierId);
      if (supplier === null) throw notFound();
      await this.checkDate(client, caller, scope, store, input.businessDate);
      // RTV-127: a payment from before the books is in the opening balances; it never gets an intent.
      const dates = await readBooksDates(client, caller.tenantId);
      const older = isOlder(dates, input.businessDate);
      if (older && dates.submitted) throw beforeBooksStart(dates.start!);
      await this.checkInvoices(client, supplier.id, allocations, on, older ? null : dates.start);
      if (credits.length > 0) await this.checkCredits(client, supplier.id, credits, on);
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
      await insertCredits(client, caller.tenantId, paymentId, credits);
      if (on && !older) await this.emitPosting(client, caller.tenantId, { kind: 'supplier_payment', id: paymentId, storeId: store });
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
          ...(credits.length === 0 ? {} : { credit_count: credits.length }),
          posting: on && !older ? 'pending' : 'not_enabled',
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
    const timezone = await this.liveStore(client, caller, store, scope);
    if (await isFutureBusinessDate(client, timezone, date)) throw invalid('businessDate must not be in the future.');
  }

  /** Every invoice exists and can take its allocation; the first rule that one breaks names every invoice that breaks it. */
  private async checkInvoices(
    client: PoolClient,
    supplierId: string,
    allocations: PaymentParts['allocations'],
    on: boolean,
    /** The books start date when the payment is dated from it on; null otherwise. */
    fromStart: string | null,
  ): Promise<void> {
    const invoices = await lockInvoices(
      client,
      allocations.map((a) => a.invoiceId),
    );
    if (invoices.length !== allocations.length) throw notFound();
    // RTV-127: an older invoice is owed in ERPNext from the opening; what is paid on it from the start has to reach it.
    if (!on && fromStart !== null && invoices.some((i) => i.posting_status_id === null && i.invoice_date < fromStart)) {
      throw olderPurchaseNeedsPosting();
    }
    // The reading's age before the figures: a newer reading in between can only make the figures newer.
    const reading = await supplierBalanceReadingState(client);
    const balances = await invoiceBalances(
      client,
      invoices.map((i) => i.id),
    );
    const refuse = (code: string, message: string, breaks: (b: InvoiceBalanceRow) => boolean): void => {
      const broken = [...balances.values()].filter(breaks);
      if (broken.length === 0) return;
      const returns = code === 'invoice_blocked_by_return' ? { returns: broken.flatMap((b) => b.blocking).slice(0, MAX_BLOCKING_RETURNS).map(returnReferenceBody) } : {};
      throw unprocessable(code, message, { invoiceIds: broken.map((b) => b.id), ...returns });
    };
    const sent = (b: InvoiceBalanceRow): boolean => b.state !== 'before_books_start';
    const others = new Set(invoices.filter((i) => i.supplier_id !== supplierId).map((i) => i.id));
    const amounts = new Map(allocations.map((a) => [a.invoiceId, amountOf(a.amount)]));

    refuse(
      'invoice_not_payable',
      'An invoice is of another supplier, was refused or cancelled in ERPNext, or was recorded before the books started.',
      (b) => others.has(b.id) || b.state === 'cancelled' || b.state === 'refused' || (!sent(b) && (on || b.owed === null)),
    );
    refuse('posting_off', 'An invoice is in ERPNext and purchase posting is switched off, so ERPNext would never hear of this payment.', (b) => sent(b) && !on);
    refuse('invoice_updating', 'An invoice is still on its way to ERPNext.', (b) => sent(b) && !b.settled);
    if (!reading.usable && [...balances.values()].some(sent)) throw new BalanceUnavailable(reading);
    refuse('invoice_updating', 'An invoice was posted after the last reading.', (b) => b.state === 'updating' || b.state === 'not_read');
    refuse('invoice_blocked_by_return', 'An invoice has a return that ERPNext has not confirmed.', (b) => b.blocking.length > 0);
    refuse('invoice_not_payable', 'Nothing is owed on an invoice.', (b) => amountOf(b.owed!) === 0n);
    refuse('over_allocated', 'An allocation is above what can still be paid on the invoice.', (b) => amounts.get(b.id)! > amountOf(b.available!));
  }

  /** Every credit is a return of the supplier with that much left in ERPNext. */
  private async checkCredits(client: PoolClient, supplierId: string, credits: PaymentParts['credits'], on: boolean): Promise<void> {
    const ids = credits.map((c) => c.returnId);
    await lockSupplierReturns(client, supplierId, ids);
    const left = new Map(on ? (await supplierCredits(client, supplierId)).map((c) => [c.id, amountOf(c.available)]) : []);
    const missing = credits.filter((c) => amountOf(c.amount) > (left.get(c.returnId) ?? 0n)).map((c) => c.returnId);
    if (missing.length === 0) return;
    throw unprocessable('credit_not_available', 'A supplier credit is no longer there, or less is left of it.', {
      returns: (await returnReferences(client, supplierId, missing)).map(returnReferenceBody),
    });
  }
}
