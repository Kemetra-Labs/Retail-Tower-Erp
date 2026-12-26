/**
 * SupplierInvoiceService — Jira RT-1691 (W10 I-10b): supplier invoices of console-purchasing.openapi.yaml (RT-1690).
 *
 * Recording is ONE transaction: the invoice and its lines, the billed receipts' link (`basis: receipts`) or one inbound
 * stock movement per line at the receiving store (`basis: direct`), the audit row and, when purchase posting is on for
 * the tenant, the `purchase_invoice` posting intent over the frozen body (a `direct` invoice's effects linked to it).
 * A 4xx writes nothing.
 *
 * A receipt is billable once, by an invoice of its supplier, and only when it is posted (or, while purchase posting is
 * still off for the tenant, recorded without an intent). While posting is on, the invoice bills what was received less
 * what was already returned (RTV-80): ERPNext gets no debit note for a return made before the bill, so billing it in
 * full would leave the supplier owed for goods given back. While posting is off it bills in full, and the balance
 * subtracts the return. Input VAT
 * needs the tenant's VAT switch (RT-1694), which does not exist yet: `vatApplies` is 422 `vat_not_registered` until it
 * lands. Backend-Core never computes tax; it only checks `supplierTotal` against the net amount (plus 14% with VAT),
 * within 0.01 per line.
 */
import { Injectable } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';
import { z } from 'zod';

import type { StoreScope } from '../context';
import { liveApprovalRequestIds } from '../inventory';
import { tenantCurrencyCode } from '../tenants';
import {
  PurchasingBase,
  badToken,
  beforeBooksStart,
  olderPurchaseNeedsPosting,
  checkPostedCosts,
  conflict,
  goodsLineFields,
  groupBy,
  invalid,
  isSettled,
  isUniqueViolation,
  notFound,
  priceLines,
  recordedAtToken,
  totalOf,
  unprocessable,
  type Body,
  type GoodsLineInput,
  type PurchasingCaller,
} from './purchasing.base';
import { purchaseItemRefs } from '../erp-sync';
import { isCarried, isOlder, readBooksDates, type BooksDates } from './books-dates';
import { COST_SCALE, CURRENCY_SCALE, QUANTITY_SCALE, atScale, fromScaled, lineCostOf, toScaled, POSTED_COST_SCALE } from './purchasing.money';
import { invoiceBody } from './purchasing.projection';
import { isFutureBusinessDate, loadReceiptLines, loadSupplier, lockReceipts, type ReceiptLineRow, type SupplierRow } from './purchasing.store';
import { invoiceBalances, type InvoicePayment } from './supplier-balance.store';
import { goodsLeftRequestIds } from './supplier-return-requests.store';
import {
  freezeInvoiceWarehouse,
  insertInvoice,
  insertInvoiceLines,
  invoiceNumberTaken,
  isFutureAnywhere,
  listInvoices,
  loadInvoice,
  loadInvoiceLines,
  markReceiptsBilled,
  type InvoiceLineInsert,
  type InvoiceRow,
} from './supplier-invoices.store';

interface InvoiceHeadInput {
  readonly supplierId: string;
  readonly supplierInvoiceNumber: string;
  readonly invoiceDate: string;
  readonly dueDate: string;
  readonly vatApplies: boolean;
  readonly supplierTotal: string;
  readonly note?: string | undefined;
}

export type CreateInvoiceInput =
  | (InvoiceHeadInput & { readonly basis: 'receipts'; readonly receiptIds: readonly string[] })
  | (InvoiceHeadInput & { readonly basis: 'direct'; readonly storeId: string; readonly lines: readonly GoodsLineInput[] });

const INVOICE_NUMBER_INDEX = 'UQ_idx_supplier_invoices_number';
const VAT_FACTOR_PERCENT = 114n;
const CENT_AT_COST_SCALE = 10n ** BigInt(COST_SCALE - CURRENCY_SCALE);

const InvoiceToken = recordedAtToken('invoices', { sp: z.string().nullable(), p: z.enum(['unpaid', 'partly_paid', 'paid']).nullable() });

/** The lines and the shape an invoice takes from its basis, before anything is written. */
interface InvoicePlan {
  readonly storeId: string | null;
  readonly receiptIds: readonly string[];
  readonly lines: readonly Omit<InvoiceLineInsert, 'id' | 'lineSeq' | 'movementId'>[];
  readonly netAmount: string;
  /** The net of the receipts with nothing taken off, when returns made before the bill lower `netAmount`. */
  readonly beforeReturns: string | null;
  /** The `direct` invoice's stock receipt: the warehouse (posting on) and the lines to move. */
  readonly direct: { readonly warehouse: string | null; readonly goods: ReturnType<typeof priceLines> } | null;
  /** Whether this invoice gets a posting intent: purchase posting is on, and it is not carried into the opening. */
  readonly posts: boolean;
}

const duplicateNumber = (): Error => conflict('duplicate_supplier_invoice', 'This supplier already has an invoice with this number.');

/** How far `supplierTotal` is from `netAmount` (plus 14% VAT), at the cost scale. */
function distance(netAmount: string, supplierTotal: string, vatApplies: boolean): bigint {
  const net = toScaled(netAmount, COST_SCALE)!;
  const expected = vatApplies ? (net * VAT_FACTOR_PERCENT) / 100n : net;
  const total = toScaled(supplierTotal, COST_SCALE)!;
  return total > expected ? total - expected : expected - total;
}

/** Whether `supplierTotal` is `netAmount` (plus 14% VAT) within 0.01 per line. */
function totalsMatch(netAmount: string, supplierTotal: string, vatApplies: boolean, lineCount: number): boolean {
  return distance(netAmount, supplierTotal, vatApplies) <= CENT_AT_COST_SCALE * BigInt(lineCount);
}

/** 422 `total_mismatch`, or `returned_goods_billed` when the total is that of the goods before their return (RTV-80). */
function checkSupplierTotal(plan: InvoicePlan, supplierTotal: string, vatApplies: boolean): void {
  const fits = (net: string): boolean => totalsMatch(net, supplierTotal, vatApplies, plan.lines.length);
  // A small return can sit inside the tolerance of many lines: a total nearer the unreturned net still bills it.
  const billsReturns =
    plan.beforeReturns !== null && distance(plan.beforeReturns, supplierTotal, vatApplies) < distance(plan.netAmount, supplierTotal, vatApplies);
  if (fits(plan.netAmount) && !billsReturns) return;
  if (billsReturns && fits(plan.beforeReturns!)) {
    throw unprocessable(
      'returned_goods_billed',
      'supplierTotal includes goods already returned to the supplier. Bill what was received less what was returned.',
    );
  }
  throw unprocessable('total_mismatch', 'supplierTotal does not match the invoice lines.');
}

/** ERPNext keeps an invoice total in the currency's decimals, so one with more could never equal it. */
function checkPostedTotal(supplierTotal: string): void {
  if (atScale(supplierTotal, CURRENCY_SCALE) === null) {
    throw invalid(`supplierTotal has more than ${CURRENCY_SCALE} decimal places, the most an invoice sent to ERPNext can total.`);
  }
}

/**
 * RTV-127: an older receipt may hold a unit cost finer than the posting feed carries, taken while posting was off. The
 * bill sends it at the feed's precision when that gives the same line amount, and is refused otherwise.
 */
function postableUnitCost(unitCost: string, quantity: string, lineCost: string): string {
  const step = 10n ** BigInt(COST_SCALE - POSTED_COST_SCALE);
  const rounded = ((toScaled(unitCost, COST_SCALE)! + step / 2n) / step) * step;
  const amount = lineCostOf(toScaled(quantity, QUANTITY_SCALE)!, rounded);
  if (amount * CENT_AT_COST_SCALE !== toScaled(lineCost, COST_SCALE)!) {
    throw unprocessable('receipt_not_billable', 'A receipt line has a unit cost with more decimals than ERPNext can be sent without changing its amount.');
  }
  return fromScaled(rounded, COST_SCALE);
}

/** RTV-127: what the books start date and the posting switch allow a bill for these receipts. */
function checkBillDates(
  receipts: readonly { readonly posting_status_id: string | null }[],
  carried: ReadonlySet<string>,
  dates: BooksDates,
  invoiceDate: string,
  on: boolean,
): void {
  if (!on && receipts.some((r) => r.posting_status_id !== null)) {
    throw unprocessable('posting_off', 'A receipt is in ERPNext and purchase posting is switched off, so ERPNext would never hear of this invoice.');
  }
  // After the opening is sent, the only new bill dated before the books is a late one for carried receipts.
  if (dates.submitted && isOlder(dates, invoiceDate) && carried.size < receipts.length) throw beforeBooksStart(dates.start!);
  // An older receipt's value enters ERPNext with the opening. A bill after that has to reach ERPNext too.
  if (!on && carried.size > 0 && (dates.submitted || !isOlder(dates, invoiceDate))) throw olderPurchaseNeedsPosting();
}

@Injectable()
export class SupplierInvoiceService extends PurchasingBase {
  private async bodies(client: PoolClient, rows: readonly InvoiceRow[]): Promise<Body[]> {
    const lines = await loadInvoiceLines(
      client,
      rows.map((r) => r.id),
    );
    const states = await this.postingStates(
      client,
      rows.map((r) => r.posting_status_id),
    );
    const balances = await invoiceBalances(
      client,
      rows.map((r) => r.id),
    );
    const byInvoice = groupBy(lines, (l) => l.invoice_id);
    return rows.map((r) =>
      invoiceBody(r, byInvoice.get(r.id) ?? [], balances.get(r.id)!, r.posting_status_id === null ? undefined : states.get(r.posting_status_id)),
    );
  }

  async listInvoices(
    caller: PurchasingCaller,
    query: { supplierId: string | null; payment: InvoicePayment | null; pageToken: string | null; pageSize: number | null },
  ): Promise<Body> {
    const supplier = query.supplierId?.toLowerCase() ?? null;
    const after = this.decodeToken(query.pageToken, InvoiceToken);
    if (after !== null && (after.sp !== supplier || after.p !== query.payment)) throw badToken();
    return this.listPage(
      caller,
      query.pageSize,
      (client, limit) =>
        listInvoices(client, { supplierId: supplier, payment: query.payment, after: after && { recordedAt: after.k, id: after.id }, limit }),
      (client, page) => this.bodies(client, page),
      (last) => ({ l: 'invoices', sp: supplier, p: query.payment, k: last.recorded_at, id: last.id }),
    );
  }

  async getInvoice(caller: PurchasingCaller, invoiceId: string): Promise<Body> {
    return this.run(caller, async (client) => {
      await this.access(client, caller);
      const row = await loadInvoice(client, invoiceId);
      if (row === null) throw notFound();
      return (await this.bodies(client, [row]))[0]!;
    });
  }

  async createInvoice(caller: PurchasingCaller, input: CreateInvoiceInput): Promise<Body> {
    if (input.dueDate < input.invoiceDate) throw invalid('dueDate must not be before invoiceDate.');
    const goods = input.basis === 'direct' ? priceLines(input.lines) : null;
    try {
      return await this.recordDocument(caller, async (client, on) => {
        if (on) checkPostedTotal(input.supplierTotal);
        checkPostedCosts(on, goods ?? []);
        const { scope } = await this.access(client, caller);
        const supplier = await loadSupplier(client, input.supplierId);
        if (supplier === null) throw notFound();
        if (!supplier.active) throw unprocessable('supplier_inactive', 'The supplier is inactive.');
        const dates = await readBooksDates(client, caller.tenantId);
        const plan =
          input.basis === 'direct'
            ? await this.directPlan(client, caller, scope, input.storeId.toLowerCase(), goods!, input.invoiceDate, on, dates)
            : await this.receiptsPlan(client, caller, scope, supplier, input.receiptIds, input.invoiceDate, on, dates);
        if (input.vatApplies) {
          throw unprocessable('vat_not_registered', 'The tenant is not VAT-registered, so an invoice cannot carry Input VAT.');
        }
        checkSupplierTotal(plan, input.supplierTotal, input.vatApplies);
        if (await invoiceNumberTaken(client, supplier.id, input.supplierInvoiceNumber)) throw duplicateNumber();
        return await this.record(client, caller, supplier, input, plan);
      });
    } catch (err: unknown) {
      if (isUniqueViolation(err, INVOICE_NUMBER_INDEX)) throw duplicateNumber();
      throw err;
    }
  }

  /**
   * `basis: receipts`: every receipt exists, is in scope, is the supplier's, unbilled and posted. Posting off bills the
   * receipt lines in full; posting on bills what is left of them after returns, and every receipt must have something left.
   */
  private async receiptsPlan(
    client: PoolClient,
    caller: PurchasingCaller,
    scope: StoreScope,
    supplier: SupplierRow,
    requested: readonly string[],
    invoiceDate: string,
    on: boolean,
    dates: BooksDates,
  ): Promise<InvoicePlan> {
    const ids = requested.map((id) => id.toLowerCase());
    const receipts = await lockReceipts(client, ids);
    if (receipts.length !== ids.length) throw notFound();
    for (const r of receipts) await this.requireStore(client, caller, r.store_id, scope);
    if (await isFutureAnywhere(client, invoiceDate)) throw invalid('invoiceDate must not be in the future.');
    const states = await this.postingStates(
      client,
      receipts.map((r) => r.posting_status_id),
    );
    // RTV-127: an older receipt is billable without a posting: its value is "received, not billed" in the opening.
    const carried = new Set(receipts.filter((r) => isCarried(dates, r)).map((r) => r.id));
    checkBillDates(receipts, carried, dates, invoiceDate, on);
    const posts = on && !(isOlder(dates, invoiceDate) && !dates.submitted);
    const billable = (r: (typeof receipts)[number]): boolean =>
      r.supplier_id === supplier.id &&
      r.invoice_id === null &&
      (carried.has(r.id) ||
        isSettled(r.posting_status_id, r.posting_status_id === null ? undefined : states.get(r.posting_status_id), on));
    if (!receipts.every(billable)) {
      throw unprocessable('receipt_not_billable', 'A receipt is already billed, of another supplier, or not posted yet.');
    }
    // RTV-80: goods that already left but still wait for a second person would be billed, then never credited.
    if (on && (await liveApprovalRequestIds(client, await goodsLeftRequestIds(client, ids))).length > 0) {
      throw unprocessable(
        'return_waiting_approval',
        'A return of goods that already left is waiting for approval. Approve or reject it, then record the bill.',
      );
    }
    const order = new Map(ids.map((id, i) => [id, i]));
    const lines = (await loadReceiptLines(client, ids)).sort(
      (a, b) => order.get(a.receipt_id)! - order.get(b.receipt_id)! || a.line_seq - b.line_seq,
    );
    const billed = lines.flatMap((l) => {
      // A bill ERPNext never gets is in full: what was returned is taken off it where it is counted (older-purchases.ts).
      const returned = (carried.has(l.receipt_id) ? posts : on) ? toScaled(l.returned_quantity, QUANTITY_SCALE)! : 0n;
      if (returned === 0n) return [{ line: l, quantity: l.quantity, lineCost: l.line_cost }];
      const left = toScaled(l.quantity, QUANTITY_SCALE)! - returned;
      if (left <= 0n) return [];
      const cost = lineCostOf(left, toScaled(l.unit_cost, COST_SCALE)!);
      return [{ line: l, quantity: fromScaled(left, QUANTITY_SCALE), lineCost: fromScaled(cost, CURRENCY_SCALE) }];
    });
    if (new Set(billed.map((b) => b.line.receipt_id)).size !== ids.length) {
      throw unprocessable('receipt_not_billable', 'Everything on a receipt was returned to the supplier, so there is nothing to bill.');
    }
    // An older receipt froze no ERPNext Item: the bill takes the current mapping.
    const older = posts
      ? await purchaseItemRefs(client, [...new Set(billed.filter((b) => carried.has(b.line.receipt_id)).map((b) => b.line.tenant_product_ref))])
      : new Map<string, string>();
    const itemRef = (l: ReceiptLineRow): string | null => (carried.has(l.receipt_id) ? older.get(l.tenant_product_ref) ?? null : l.erpnext_item_ref);
    const unitCostOf = (b: (typeof billed)[number]): string =>
      posts && carried.has(b.line.receipt_id) ? postableUnitCost(b.line.unit_cost, b.quantity, b.lineCost) : b.line.unit_cost;
    if (posts && billed.some((b) => itemRef(b.line) === null)) {
      throw unprocessable('item_not_mapped', 'A billed receipt line has no ERPNext Item.');
    }
    const net = (costs: readonly string[]): string =>
      fromScaled(costs.reduce((sum, c) => sum + toScaled(c, COST_SCALE)!, 0n) / CENT_AT_COST_SCALE, CURRENCY_SCALE);
    const netAmount = net(billed.map((b) => b.lineCost));
    const beforeReturns = net(lines.map((l) => l.line_cost));
    return {
      storeId: null,
      receiptIds: ids,
      lines: billed.map((b) => {
        const { line: l, quantity, lineCost } = b;
        return {
        receiptId: l.receipt_id,
        receiptLineId: l.id,
        tenantProductRef: l.tenant_product_ref,
        productName: l.product_name,
        quantity,
        stockingUnit: l.stocking_unit,
        unitCost: unitCostOf(b),
        lineCost,
        erpnextItemRef: posts ? itemRef(l) : null,
        };
      }),
      netAmount,
      beforeReturns: beforeReturns === netAmount ? null : beforeReturns,
      direct: null,
      posts,
    };
  }

  /** `basis: direct`: the store is in scope and live, the products receivable, and (posting on) mapped. */
  private async directPlan(
    client: PoolClient,
    caller: PurchasingCaller,
    scope: StoreScope,
    store: string,
    goods: ReturnType<typeof priceLines>,
    invoiceDate: string,
    on: boolean,
    dates: BooksDates,
  ): Promise<InvoicePlan> {
    const older = isOlder(dates, invoiceDate);
    if (older && dates.submitted) throw beforeBooksStart(dates.start!);
    const timezone = await this.liveStore(client, caller, store, scope);
    const productIds = [...new Set(goods.map((l) => l.tenantProductRef))];
    const products = await this.receivableProducts(client, caller.tenantId, productIds);
    if (await isFutureBusinessDate(client, timezone, invoiceDate)) throw invalid('invoiceDate must not be in the future.');
    const refs = on && !older ? await this.goodsErpRefs(client, store, productIds) : null;
    return {
      storeId: store,
      receiptIds: [],
      lines: goods.map((l) => ({
        ...goodsLineFields(l, products),
        receiptId: null,
        receiptLineId: null,
        erpnextItemRef: refs?.items.get(l.tenantProductRef) ?? null,
      })),
      netAmount: totalOf(goods),
      beforeReturns: null,
      direct: { warehouse: refs?.warehouse ?? null, goods },
      posts: on && !older,
    };
  }

  private async record(
    client: PoolClient,
    caller: PurchasingCaller,
    supplier: SupplierRow,
    input: CreateInvoiceInput,
    plan: InvoicePlan,
  ): Promise<Body> {
    const on = plan.posts;
    const currency = await tenantCurrencyCode(client, caller.tenantId);
    if (currency === null) throw notFound();
    const invoiceId = newId();
    await insertInvoice(client, {
      id: invoiceId,
      tenantId: caller.tenantId,
      basis: input.basis,
      supplier,
      supplierInvoiceNumber: input.supplierInvoiceNumber,
      invoiceDate: input.invoiceDate,
      dueDate: input.dueDate,
      storeId: plan.storeId,
      currencyCode: currency,
      vatApplies: input.vatApplies,
      netAmount: plan.netAmount,
      supplierTotal: input.supplierTotal,
      note: input.note ?? null,
      createdBy: caller.userId,
    });
    const movementIds = plan.direct === null ? [] : await this.moveGoods(client, caller, plan.storeId!, 'purchase_receipt', invoiceId, plan.direct.goods);
    await insertInvoiceLines(
      client,
      caller.tenantId,
      invoiceId,
      plan.lines.map((l, i) => ({ ...l, id: newId(), lineSeq: i + 1, movementId: movementIds[i] ?? null })),
    );
    if (plan.receiptIds.length > 0) await markReceiptsBilled(client, invoiceId, plan.receiptIds);
    if (on) {
      if (plan.direct?.warehouse) await freezeInvoiceWarehouse(client, invoiceId, plan.direct.warehouse);
      await this.emitPosting(client, caller.tenantId, { kind: 'purchase_invoice', id: invoiceId, storeId: plan.storeId }, movementIds);
    }
    await this.audit(client, caller, {
      action: 'purchasing.supplier_invoice.recorded',
      targetType: 'supplier_invoice',
      targetId: invoiceId,
      storeId: plan.storeId,
      metadata: {
        invoice_id: invoiceId,
        supplier_id: supplier.id,
        basis: input.basis,
        line_count: plan.lines.length,
        receipt_count: plan.receiptIds.length,
        posting: on ? 'pending' : 'not_enabled',
      },
    });
    return (await this.bodies(client, [(await loadInvoice(client, invoiceId))!]))[0]!;
  }

}
