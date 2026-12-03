/**
 * SupplierInvoiceService — Jira RT-1691 (W10 I-10b): supplier invoices of console-purchasing.openapi.yaml (RT-1690).
 *
 * Recording is ONE transaction: the invoice and its lines, the billed receipts' link (`basis: receipts`) or one inbound
 * stock movement per line at the receiving store (`basis: direct`), the audit row and, when purchase posting is on for
 * the tenant, the `purchase_invoice` posting intent over the frozen body (a `direct` invoice's effects linked to it).
 * A 4xx writes nothing.
 *
 * A receipt is billable once, in full, by an invoice of its supplier, and only when it is posted (or, while purchase
 * posting is still off for the tenant, recorded without an intent: the activation backfill posts it first). Input VAT
 * needs the tenant's VAT switch (RT-1694), which does not exist yet: `vatApplies` is 422 `vat_not_registered` until it
 * lands. Backend-Core never computes tax; it only checks `supplierTotal` against the net amount (plus 14% with VAT),
 * within 0.01 per line.
 */
import { Injectable } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';
import { z } from 'zod';

import { insertPurchasePosting } from '../catalog';
import type { StoreScope } from '../context';
import { linkPurchaseEffects } from '../inventory';
import { liveStoreTimezone } from '../stores';
import { tenantCurrencyCode } from '../tenants';
import {
  PurchasingBase,
  badToken,
  conflict,
  goodsLineFields,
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
import { COST_SCALE, CURRENCY_SCALE, fromScaled, toScaled } from './purchasing.money';
import {
  PURCHASE_SOURCE_SYSTEM,
  goodsReceiptExternalId,
  purchaseInvoiceBody,
  purchasePayloadHash,
  supplierInvoiceExternalId,
} from './purchasing.posting';
import { invoiceBody } from './purchasing.projection';
import { isFutureBusinessDate, loadReceiptLines, loadSupplier, lockReceipts, postingEnabled, type SupplierRow } from './purchasing.store';
import {
  freezeInvoicePosting,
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

type InvoicePaymentFilter = 'unpaid' | 'partly_paid' | 'paid';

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
  /** The `direct` invoice's stock receipt: the warehouse (posting on) and the lines to move. */
  readonly direct: { readonly warehouse: string | null; readonly goods: ReturnType<typeof priceLines> } | null;
}

const duplicateNumber = (): Error => conflict('duplicate_supplier_invoice', 'This supplier already has an invoice with this number.');

/** 422 `total_mismatch` unless `supplierTotal` is the net amount (plus 14% VAT) within 0.01 per line. */
function checkSupplierTotal(netAmount: string, supplierTotal: string, vatApplies: boolean, lineCount: number): void {
  const net = toScaled(netAmount, COST_SCALE)!;
  const expected = vatApplies ? (net * VAT_FACTOR_PERCENT) / 100n : net;
  const total = toScaled(supplierTotal, COST_SCALE)!;
  const diff = total > expected ? total - expected : expected - total;
  if (diff > CENT_AT_COST_SCALE * BigInt(lineCount)) {
    throw unprocessable('total_mismatch', 'supplierTotal does not match the invoice lines.');
  }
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
    const byInvoice = new Map<string, typeof lines>();
    for (const l of lines) byInvoice.set(l.invoice_id, [...(byInvoice.get(l.invoice_id) ?? []), l]);
    return rows.map((r) =>
      invoiceBody(r, byInvoice.get(r.id) ?? [], r.posting_status_id === null ? undefined : states.get(r.posting_status_id)),
    );
  }

  async listInvoices(
    caller: PurchasingCaller,
    query: { supplierId: string | null; payment: InvoicePaymentFilter | null; pageToken: string | null; pageSize: number | null },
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
      return await this.run(caller, async (client) => {
        const { scope } = await this.access(client, caller);
        const supplier = await loadSupplier(client, input.supplierId);
        if (supplier === null) throw notFound();
        if (!supplier.active) throw unprocessable('supplier_inactive', 'The supplier is inactive.');
        const on = await postingEnabled(client, caller.tenantId);
        const plan =
          input.basis === 'direct'
            ? await this.directPlan(client, caller, scope, input.storeId.toLowerCase(), goods!, input.invoiceDate, on)
            : await this.receiptsPlan(client, caller, scope, supplier, input.receiptIds, input.invoiceDate, on);
        if (input.vatApplies) {
          throw unprocessable('vat_not_registered', 'The tenant is not VAT-registered, so an invoice cannot carry Input VAT.');
        }
        checkSupplierTotal(plan.netAmount, input.supplierTotal, input.vatApplies, plan.lines.length);
        if (await invoiceNumberTaken(client, supplier.id, input.supplierInvoiceNumber)) throw duplicateNumber();
        return await this.record(client, caller, supplier, input, plan, on);
      });
    } catch (err: unknown) {
      if (isUniqueViolation(err, INVOICE_NUMBER_INDEX)) throw duplicateNumber();
      throw err;
    }
  }

  /** `basis: receipts`: every receipt exists, is in scope, is the supplier's, unbilled and posted; billed in full. */
  private async receiptsPlan(
    client: PoolClient,
    caller: PurchasingCaller,
    scope: StoreScope,
    supplier: SupplierRow,
    requested: readonly string[],
    invoiceDate: string,
    on: boolean,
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
    const billable = (r: (typeof receipts)[number]): boolean =>
      r.supplier_id === supplier.id &&
      r.invoice_id === null &&
      isSettled(r.posting_status_id, r.posting_status_id === null ? undefined : states.get(r.posting_status_id), on);
    if (!receipts.every(billable)) {
      throw unprocessable('receipt_not_billable', 'A receipt is already billed, of another supplier, or not posted yet.');
    }
    const order = new Map(ids.map((id, i) => [id, i]));
    const lines = (await loadReceiptLines(client, ids)).sort(
      (a, b) => order.get(a.receipt_id)! - order.get(b.receipt_id)! || a.line_seq - b.line_seq,
    );
    if (on && lines.some((l) => l.erpnext_item_ref === null)) {
      throw unprocessable('item_not_mapped', 'A billed receipt line has no ERPNext Item.');
    }
    const net = lines.reduce((sum, l) => sum + toScaled(l.line_cost, COST_SCALE)!, 0n);
    return {
      storeId: null,
      receiptIds: ids,
      lines: lines.map((l) => ({
        receiptId: l.receipt_id,
        receiptLineId: l.id,
        tenantProductRef: l.tenant_product_ref,
        productName: l.product_name,
        quantity: l.quantity,
        stockingUnit: l.stocking_unit,
        unitCost: l.unit_cost,
        lineCost: l.line_cost,
        erpnextItemRef: on ? l.erpnext_item_ref : null,
      })),
      netAmount: fromScaled(net / CENT_AT_COST_SCALE, CURRENCY_SCALE),
      direct: null,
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
  ): Promise<InvoicePlan> {
    await this.requireStore(client, caller, store, scope);
    const timezone = await liveStoreTimezone(client, caller.tenantId, store);
    if (timezone === null) throw notFound();
    const productIds = [...new Set(goods.map((l) => l.tenantProductRef))];
    const products = await this.receivableProducts(client, caller.tenantId, productIds);
    if (await isFutureBusinessDate(client, timezone, invoiceDate)) throw invalid('invoiceDate must not be in the future.');
    const refs = on ? await this.goodsErpRefs(client, store, productIds) : null;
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
      direct: { warehouse: refs?.warehouse ?? null, goods },
    };
  }

  private async record(
    client: PoolClient,
    caller: PurchasingCaller,
    supplier: SupplierRow,
    input: CreateInvoiceInput,
    plan: InvoicePlan,
    on: boolean,
  ): Promise<Body> {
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
    const movementIds = plan.direct === null ? [] : await this.receiveGoods(client, caller, plan.storeId!, invoiceId, plan.direct.goods);
    await insertInvoiceLines(
      client,
      caller.tenantId,
      invoiceId,
      plan.lines.map((l, i) => ({ ...l, id: newId(), lineSeq: i + 1, movementId: movementIds[i] ?? null })),
    );
    if (plan.receiptIds.length > 0) await markReceiptsBilled(client, invoiceId, plan.receiptIds);
    if (on) await this.emitIntent(client, caller.tenantId, invoiceId, plan, movementIds);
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

  /** Write the `purchase_invoice` intent over the frozen body, freeze the warehouse, link a `direct` invoice's effects. */
  private async emitIntent(
    client: PoolClient,
    tenantId: string,
    invoiceId: string,
    plan: InvoicePlan,
    movementIds: readonly string[],
  ): Promise<void> {
    const head = (await loadInvoice(client, invoiceId))!;
    const lines = await loadInvoiceLines(client, [invoiceId]);
    const warehouse = plan.direct?.warehouse ?? null;
    const body = purchaseInvoiceBody({
      invoiceRef: head.id,
      basis: head.basis,
      supplier: { supplierRef: head.supplier_id, name: head.supplier_name, taxRegistrationNumber: head.supplier_tax_registration_number },
      supplierInvoiceNumber: head.supplier_invoice_number,
      dueDate: head.due_date,
      recordedAt: head.recorded_at,
      currencyCode: head.currency_code,
      vatApplies: head.vat_applies,
      supplierTotal: head.supplier_total,
      againstReceipts: plan.receiptIds.map(goodsReceiptExternalId),
      ...(warehouse === null ? {} : { warehouseRef: warehouse }),
      lines: lines.map((l) => ({
        lineRef: l.id,
        receiptLineRef: l.receipt_line_id,
        erpnextItemRef: l.erpnext_item_ref!,
        quantity: l.quantity,
        unit: l.stocking_unit,
        unitCost: l.unit_cost,
      })),
    });
    const intent = await insertPurchasePosting(client, {
      tenantId,
      storeId: head.store_id,
      kind: 'purchase_invoice',
      sourceRefId: invoiceId,
      sourceSystem: PURCHASE_SOURCE_SYSTEM,
      externalId: supplierInvoiceExternalId(invoiceId),
      payloadHash: purchasePayloadHash(body),
    });
    await freezeInvoicePosting(client, invoiceId, warehouse, intent.id);
    if (movementIds.length > 0) await linkPurchaseEffects(client, intent.id, movementIds);
  }
}
