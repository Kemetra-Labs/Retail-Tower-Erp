/**
 * PurchasingService — Jira RT-1691 (W10 I-10b, Epic RT-1653): the runtime of the suppliers and goods-receipt
 * operations of console-purchasing.openapi.yaml (RT-1690).
 *
 *   - Suppliers: list, read, create, edit (optimistic `version`). One active supplier per name (case-insensitive).
 *   - Goods receipts: list a store's receipts, read one, record one. Recording is ONE transaction: the receipt and its
 *     lines, one `inbound` stock movement per line (`event_type = purchase_receipt`) with its integration record, the
 *     audit row and, when purchase posting is on for the tenant, the `purchase_receipt` posting intent with the ERP
 *     item and warehouse references frozen and the effects linked to it. A 4xx writes nothing.
 *
 * Access (decided before any read of a purchasing record): the controller's `RolesGuard` admits the operation's roles
 * (a session platform admin decides as owner, RT-1470); a store-bound operation then needs the store in the caller's
 * scope: owner and tenant_admin tenant-wide, a store_manager only inside its stores. Every refusal is the
 * non-disclosing 404.
 *
 * Every command runs in one `runWithTenantContext` transaction (RLS on the session tenant). Imports of other modules go
 * through their root ports (RT-1453).
 */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { runWithTenantContext } from '@data-pulse-2/db';
import { newId } from '@data-pulse-2/shared';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

import { insertAuditRowInTransaction } from '../audit';
import {
  insertPurchasePosting,
  purchaseItemRefs,
  purchasePostingStates,
  purchaseProductFacts,
  purchaseStoreWarehouseRef,
  type PurchaseProductFacts,
} from '../catalog';
import { UUID_RE_I } from '../common/ids';
import { decodeOpaque, encodeOpaque } from '../common/cursor/opaque-cursor';
import {
  MembershipRepository,
  callerStoreScope,
  findCallerRoleCode,
  type StoreScope,
  type TenantContextRequest,
} from '../context';
import { PG_POOL } from '../database';
import { appendPurchaseMovements, linkPurchaseEffects } from '../inventory';
import { liveStoreTimezone } from '../stores';
import { tenantCurrencyCode } from '../tenants';
import { CURRENCY_SCALE, COST_SCALE, QUANTITY_SCALE, fromScaled, lineCostOf, toScaled } from './purchasing.money';
import {
  PURCHASE_SOURCE_SYSTEM,
  goodsReceiptExternalId,
  purchasePayloadHash,
  purchaseReceiptBody,
} from './purchasing.posting';
import { receiptBody, supplierBody } from './purchasing.projection';
import {
  activeNameTaken,
  freezeReceiptPosting,
  insertReceipt,
  insertReceiptLines,
  insertSupplier,
  isFutureBusinessDate,
  listReceipts,
  listSuppliers,
  loadReceipt,
  loadReceiptLines,
  loadSupplier,
  postingEnabled,
  updateSupplier,
  type ReceiptLineRow,
  type ReceiptRow,
  type SupplierRow,
} from './purchasing.store';

type Body = Record<string, unknown>;

export interface PurchasingCaller {
  readonly tenantId: string;
  readonly userId: string;
  readonly context: NonNullable<TenantContextRequest['context']>;
  readonly requestId: string | null;
}

export interface SupplierFields {
  readonly name?: string | undefined;
  readonly taxRegistrationNumber?: string | null | undefined;
  readonly phone?: string | null | undefined;
  readonly defaultPaymentTermsDays?: number | null | undefined;
  readonly note?: string | undefined;
}

export interface UpdateSupplierInput extends SupplierFields {
  readonly version: number;
  readonly active?: boolean | undefined;
}

export interface CreateReceiptInput {
  readonly supplierId: string;
  readonly businessDate: string;
  readonly supplierDeliveryNote?: string | undefined;
  readonly note?: string | undefined;
  readonly lines: readonly {
    readonly tenantProductRef: string;
    readonly quantity: string;
    readonly stockingUnit: string;
    readonly unitCost: string;
  }[];
}

// ---- errors of the RT-1690 envelope --------------------------------------------------------------------------------

const notFound = (): Error => new NotFoundException('Not Found');
const invalid = (message: string): Error => new BadRequestException({ code: 'validation_error', message });
const conflict = (code: string, message: string): Error => new ConflictException({ code, message });
const unprocessable = (code: string, message: string): Error => new UnprocessableEntityException({ code, message });

const SUPPLIER_NAME_INDEX = 'UQ_idx_suppliers_active_name';
const DEFAULT_PAGE_SIZE = 50;

/** A unique violation of the one-active-supplier-per-name index (a concurrent create or reactivation). */
function isSupplierNameViolation(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string };
  return e.code === '23505' && e.constraint === SUPPLIER_NAME_INDEX;
}

// ---- page tokens ---------------------------------------------------------------------------------------------------

const SupplierToken = z.object({ l: z.literal('suppliers'), i: z.boolean(), n: z.string(), id: z.string().regex(UUID_RE_I) }).strict();
const ReceiptToken = z
  .object({
    l: z.literal('receipts'),
    s: z.string(),
    sp: z.string().nullable(),
    b: z.enum(['unbilled', 'billed']).nullable(),
    k: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    id: z.string().regex(UUID_RE_I),
  })
  .strict();
const badToken = (): Error => invalid('pageToken is not a continuation token of this list.');

@Injectable()
export class PurchasingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
  ) {}

  private run<T>(caller: PurchasingCaller, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: caller.tenantId, isPlatformAdmin: false }, work);
  }

  /** The caller's role and store scope; a non-member is the non-disclosing 404. */
  private async access(client: PoolClient, caller: PurchasingCaller): Promise<{ role: string; scope: StoreScope }> {
    const role = await findCallerRoleCode(this.memberships, client, { tenantId: caller.tenantId, context: caller.context });
    if (role === null) throw notFound();
    const scope = await callerStoreScope(client, this.memberships, { tenantId: caller.tenantId, context: caller.context });
    return { role, scope };
  }

  /**
   * The store must be inside the caller's store scope (RT-51 D6 / RT-131 `callerStoreScope`): owner and tenant_admin
   * are tenant-wide unless their membership is store-specific, a store_manager covers only its stores.
   */
  private async requireStore(client: PoolClient, caller: PurchasingCaller, storeId: string, known?: StoreScope): Promise<void> {
    const scope = known ?? (await this.access(client, caller)).scope;
    if (scope.kind !== 'tenant' && !scope.storeIds.includes(storeId.toLowerCase())) throw notFound();
  }

  private audit(
    client: PoolClient,
    caller: PurchasingCaller,
    row: { action: string; targetType: string; targetId: string; storeId: string | null; metadata: Body },
  ): Promise<unknown> {
    return insertAuditRowInTransaction(client, {
      tenantId: caller.tenantId,
      actorUserId: caller.userId,
      storeId: row.storeId,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      requestId: caller.requestId !== null && UUID_RE_I.test(caller.requestId) ? caller.requestId : null,
      metadata: row.metadata,
    });
  }

  // ---- suppliers ---------------------------------------------------------------------------------------------------

  async listSuppliers(
    caller: PurchasingCaller,
    query: { includeInactive: boolean; pageToken: string | null; pageSize: number | null },
  ): Promise<Body> {
    const after = query.pageToken === null ? null : decodeOpaque(query.pageToken, SupplierToken, badToken);
    if (after !== null && after.i !== query.includeInactive) throw badToken();
    const limit = query.pageSize ?? DEFAULT_PAGE_SIZE;
    return this.run(caller, async (client) => {
      await this.access(client, caller);
      const rows = await listSuppliers(client, {
        includeInactive: query.includeInactive,
        after: after === null ? null : { name: after.n, id: after.id },
        limit: limit + 1,
      });
      const on = await postingEnabled(client, caller.tenantId);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        items: page.map((r) => supplierBody(r, on)),
        ...(rows.length > limit && last
          ? { nextPageToken: encodeOpaque({ l: 'suppliers', i: query.includeInactive, n: last.sort_name, id: last.id }) }
          : {}),
      };
    });
  }

  async getSupplier(caller: PurchasingCaller, supplierId: string): Promise<Body> {
    return this.run(caller, async (client) => {
      await this.access(client, caller);
      const row = await loadSupplier(client, supplierId);
      if (row === null) throw notFound();
      return supplierBody(row, await postingEnabled(client, caller.tenantId));
    });
  }

  /**
   * A supplier write: `work` changes the row (on the caller's tenant context, after the role check) and names its audit
   * action and extra metadata; the row is audited and returned as the wire body. The partial unique index on active
   * names is the last word on a race: its violation is `supplier_name_taken`.
   */
  private async supplierWrite(
    caller: PurchasingCaller,
    work: (client: PoolClient) => Promise<{ row: SupplierRow; action: string; metadata?: Body }>,
  ): Promise<Body> {
    try {
      return await this.run(caller, async (client) => {
        await this.access(client, caller);
        const { row, action, metadata } = await work(client);
        await this.audit(client, caller, {
          action,
          targetType: 'supplier',
          targetId: row.id,
          storeId: null,
          metadata: { supplier_id: row.id, version: row.version, ...metadata },
        });
        return supplierBody(row, await postingEnabled(client, caller.tenantId));
      });
    } catch (err: unknown) {
      if (isSupplierNameViolation(err)) throw conflict('supplier_name_taken', 'Another active supplier already has this name.');
      throw err;
    }
  }

  async createSupplier(caller: PurchasingCaller, input: SupplierFields & { readonly name: string }): Promise<Body> {
    const name = input.name.trim();
    if (name.length === 0) throw invalid('name must not be blank.');
    return this.supplierWrite(caller, async (client) => {
      if (await activeNameTaken(client, name, null)) {
        throw conflict('supplier_name_taken', 'Another active supplier already has this name.');
      }
      const row = await insertSupplier(client, {
        id: newId(),
        tenantId: caller.tenantId,
        createdBy: caller.userId,
        name,
        taxRegistrationNumber: input.taxRegistrationNumber ?? null,
        phone: input.phone ?? null,
        defaultPaymentTermsDays: input.defaultPaymentTermsDays ?? null,
        note: input.note ?? null,
      });
      return { row, action: 'purchasing.supplier.created' };
    });
  }

  async updateSupplier(caller: PurchasingCaller, supplierId: string, input: UpdateSupplierInput): Promise<Body> {
    const name = input.name === undefined ? undefined : input.name.trim();
    if (name !== undefined && name.length === 0) throw invalid('name must not be blank.');
    return this.supplierWrite(caller, async (client) => {
      const current = await loadSupplier(client, supplierId, true);
      if (current === null) throw notFound();
      if (current.version !== input.version) {
        throw conflict('version_conflict', 'The supplier was changed since this version was read.');
      }
      const next = {
        name: name ?? current.name,
        taxRegistrationNumber: input.taxRegistrationNumber === undefined ? current.tax_registration_number : input.taxRegistrationNumber,
        phone: input.phone === undefined ? current.phone : input.phone,
        defaultPaymentTermsDays:
          input.defaultPaymentTermsDays === undefined ? current.default_payment_terms_days : input.defaultPaymentTermsDays,
        note: input.note === undefined ? current.note : input.note,
        active: input.active ?? current.active,
      };
      if (next.active && (await activeNameTaken(client, next.name, current.id))) {
        throw conflict('supplier_name_taken', 'Another active supplier already has this name.');
      }
      const row = await updateSupplier(client, current.id, next);
      return {
        row,
        action: 'purchasing.supplier.updated',
        metadata: {
          changed: Object.keys(input).filter((k) => k !== 'version').sort(),
          ...(next.active !== current.active ? { active: next.active } : {}),
        },
      };
    });
  }

  // ---- goods receipts ----------------------------------------------------------------------------------------------

  /** The wire bodies of `rows`, with their lines and posting states, in the order given. */
  private async receiptBodies(client: PoolClient, rows: readonly ReceiptRow[]): Promise<Body[]> {
    const lines = await loadReceiptLines(client, rows.map((r) => r.id));
    const states = await purchasePostingStates(
      client,
      rows.flatMap((r) => (r.posting_status_id === null ? [] : [r.posting_status_id])),
    );
    const byReceipt = new Map<string, ReceiptLineRow[]>();
    for (const l of lines) {
      const group = byReceipt.get(l.receipt_id);
      if (group === undefined) byReceipt.set(l.receipt_id, [l]);
      else group.push(l);
    }
    return rows.map((r) =>
      receiptBody(
        r,
        byReceipt.get(r.id) ?? [],
        r.posting_status_id === null ? undefined : states.get(r.posting_status_id),
      ),
    );
  }

  async listReceipts(
    caller: PurchasingCaller,
    storeId: string,
    query: { supplierId: string | null; billing: 'unbilled' | 'billed' | null; pageToken: string | null; pageSize: number | null },
  ): Promise<Body> {
    const store = storeId.toLowerCase();
    const supplier = query.supplierId?.toLowerCase() ?? null;
    const after = query.pageToken === null ? null : decodeOpaque(query.pageToken, ReceiptToken, badToken);
    if (after !== null && (after.s !== store || after.sp !== supplier || after.b !== query.billing)) throw badToken();
    const limit = query.pageSize ?? DEFAULT_PAGE_SIZE;
    return this.run(caller, async (client) => {
      await this.requireStore(client, caller, store);
      if ((await liveStoreTimezone(client, caller.tenantId, store)) === null) throw notFound();
      const rows = await listReceipts(client, {
        storeId: store,
        supplierId: supplier,
        billing: query.billing,
        after: after === null ? null : { recordedAt: after.k, id: after.id },
        limit: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        items: await this.receiptBodies(client, page),
        ...(rows.length > limit && last
          ? {
              nextPageToken: encodeOpaque({ l: 'receipts', s: store, sp: supplier, b: query.billing, k: last.recorded_at, id: last.id }),
            }
          : {}),
      };
    });
  }

  async getReceipt(caller: PurchasingCaller, receiptId: string): Promise<Body> {
    return this.run(caller, async (client) => {
      const { scope } = await this.access(client, caller);
      const row = await loadReceipt(client, receiptId);
      if (row === null) throw notFound();
      await this.requireStore(client, caller, row.store_id, scope);
      return (await this.receiptBodies(client, [row]))[0]!;
    });
  }

  async createReceipt(caller: PurchasingCaller, storeId: string, input: CreateReceiptInput): Promise<Body> {
    const store = storeId.toLowerCase();
    // Exact-decimal checks before any read: a quantity beyond the stock ledger's four decimals is refused, not rounded.
    const priced = input.lines.map((l, i) => {
      const quantity = toScaled(l.quantity, QUANTITY_SCALE);
      if (quantity === null) throw invalid(`lines[${i}].quantity has more than ${QUANTITY_SCALE} decimal places.`);
      if (quantity === 0n) throw invalid(`lines[${i}].quantity must be positive.`);
      const unitCost = toScaled(l.unitCost, COST_SCALE);
      if (unitCost === null) throw invalid(`lines[${i}].unitCost has more than ${COST_SCALE} decimal places.`);
      return {
        tenantProductRef: l.tenantProductRef.toLowerCase(),
        quantity: fromScaled(quantity, QUANTITY_SCALE),
        stockingUnit: l.stockingUnit,
        unitCost: fromScaled(unitCost, COST_SCALE),
        lineCost: lineCostOf(quantity, unitCost),
      };
    });
    const total = priced.reduce((sum, l) => sum + l.lineCost, 0n);

    return this.run(caller, async (client) => {
      await this.requireStore(client, caller, store);
      const timezone = await liveStoreTimezone(client, caller.tenantId, store);
      if (timezone === null) throw notFound();
      const supplier = await loadSupplier(client, input.supplierId);
      if (supplier === null) throw notFound();
      if (!supplier.active) throw unprocessable('supplier_inactive', 'The supplier is inactive.');
      if (await isFutureBusinessDate(client, timezone, input.businessDate)) {
        throw invalid('businessDate must not be in the future.');
      }
      const productIds = [...new Set(priced.map((l) => l.tenantProductRef))];
      const products = await this.receivableProducts(client, caller.tenantId, productIds);
      const currency = await tenantCurrencyCode(client, caller.tenantId);
      if (currency === null) throw notFound();

      // Posting on: every ERP reference must resolve before anything is written (422 item_not_mapped otherwise).
      const on = await postingEnabled(client, caller.tenantId);
      let refs: { warehouse: string; items: Map<string, string> } | null = null;
      if (on) {
        const items = await purchaseItemRefs(client, productIds);
        const warehouse = await purchaseStoreWarehouseRef(client, store);
        if (warehouse === null || productIds.some((id) => !items.has(id))) {
          throw unprocessable('item_not_mapped', 'A product has no ERPNext Item, or the store has no ERPNext warehouse.');
        }
        refs = { warehouse, items };
      }

      const receiptId = newId();
      await insertReceipt(client, {
        id: receiptId,
        tenantId: caller.tenantId,
        storeId: store,
        supplier,
        businessDate: input.businessDate,
        supplierDeliveryNote: input.supplierDeliveryNote ?? null,
        note: input.note ?? null,
        currencyCode: currency,
        totalCost: fromScaled(total, CURRENCY_SCALE),
        createdBy: caller.userId,
      });
      const movementIds = await appendPurchaseMovements(client, {
        tenantId: caller.tenantId,
        storeId: store,
        actorUserId: caller.userId,
        eventType: 'purchase_receipt',
        eventRefId: receiptId,
        lines: priced,
      });
      await insertReceiptLines(
        client,
        caller.tenantId,
        receiptId,
        priced.map((l, i) => ({
          id: newId(),
          lineSeq: i + 1,
          tenantProductRef: l.tenantProductRef,
          productName: products.get(l.tenantProductRef)!.name,
          quantity: l.quantity,
          stockingUnit: l.stockingUnit,
          unitCost: l.unitCost,
          lineCost: fromScaled(l.lineCost, CURRENCY_SCALE),
          movementId: movementIds[i]!,
        })),
      );

      if (refs !== null) await this.emitReceiptIntent(client, caller.tenantId, receiptId, supplier, refs, movementIds);

      await this.audit(client, caller, {
        action: 'purchasing.goods_receipt.recorded',
        targetType: 'goods_receipt',
        targetId: receiptId,
        storeId: store,
        metadata: {
          receipt_id: receiptId,
          supplier_id: supplier.id,
          line_count: priced.length,
          posting: on ? 'pending' : 'not_enabled',
        },
      });
      const row = await loadReceipt(client, receiptId);
      return (await this.receiptBodies(client, [row!]))[0]!;
    });
  }

  /** The products of the tenant among `ids`; an unknown one is 404, a batch- or serial-tracked one 400. */
  private async receivableProducts(client: PoolClient, tenantId: string, ids: readonly string[]): Promise<Map<string, PurchaseProductFacts>> {
    const products = await purchaseProductFacts(client, tenantId, ids);
    for (const id of ids) {
      const p = products.get(id);
      if (p === undefined) throw notFound();
      if (p.trackingMode !== 'none') throw invalid('A batch- or serial-tracked product cannot be received in this version.');
    }
    return products;
  }

  /** Freeze the references, write the `purchase_receipt` intent over the frozen body and link the effects to it. */
  private async emitReceiptIntent(
    client: PoolClient,
    tenantId: string,
    receiptId: string,
    supplier: SupplierRow,
    refs: { warehouse: string; items: Map<string, string> },
    movementIds: readonly string[],
  ): Promise<void> {
    const head = (await loadReceipt(client, receiptId))!;
    const lines = await loadReceiptLines(client, [receiptId]);
    const body = purchaseReceiptBody({
      receiptRef: head.id,
      storeId: head.store_id,
      supplier: { supplierRef: supplier.id, name: head.supplier_name, taxRegistrationNumber: head.supplier_tax_registration_number },
      recordedAt: head.recorded_at,
      supplierDeliveryNote: head.supplier_delivery_note,
      currencyCode: head.currency_code,
      warehouseRef: refs.warehouse,
      lines: lines.map((l) => ({
        lineRef: l.id,
        erpnextItemRef: refs.items.get(l.tenant_product_ref)!,
        quantity: l.quantity,
        unit: l.stocking_unit,
        unitCost: l.unit_cost,
      })),
    });
    const intent = await insertPurchasePosting(client, {
      tenantId,
      storeId: head.store_id,
      kind: 'purchase_receipt',
      sourceRefId: receiptId,
      sourceSystem: PURCHASE_SOURCE_SYSTEM,
      externalId: goodsReceiptExternalId(receiptId),
      payloadHash: purchasePayloadHash(body),
    });
    await freezeReceiptPosting(client, receiptId, refs.warehouse, intent.id, refs.items);
    await linkPurchaseEffects(client, intent.id, movementIds);
  }
}
