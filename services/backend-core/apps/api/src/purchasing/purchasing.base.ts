/**
 * RT-1691 (W10 I-10b): what every purchasing service shares: the caller, the errors of the RT-1690 envelope, the
 * transaction, the access and store-scope checks, the audit row, line pricing and the ERP reference lookup.
 */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { lockPostingFeedSequence, runWithTenantContext } from '@data-pulse-2/db';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

import { insertAuditRowInTransaction } from '../audit';
import { purchaseProductFacts, type PurchaseProductFacts } from '../catalog';
import {
  insertPurchasePosting,
  purchaseItemRefs,
  purchasePostingStates,
  purchaseStoreWarehouseRef,
  type PurchasePostingKind,
} from '../erp-sync';
import { decodeOpaque, encodeOpaque } from '../common/cursor/opaque-cursor';
import { UUID_RE_I } from '../common/ids';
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
import { purchasePostingSource } from './purchase-posting.bodies';
import { CURRENCY_SCALE, COST_SCALE, POSTED_COST_SCALE, QUANTITY_SCALE, atScale, fromScaled, lineCostOf, toScaled } from './purchasing.money';
import {
  PURCHASE_SOURCE_SYSTEM,
  goodsReceiptExternalId,
  supplierInvoiceExternalId,
  supplierPaymentExternalId,
  supplierReturnExternalId,
} from './purchasing.posting';
import { linkPostingIntent, postingEnabled } from './purchasing.store';

export type Body = Record<string, unknown>;

export interface PurchasingCaller {
  readonly tenantId: string;
  readonly userId: string;
  readonly context: NonNullable<TenantContextRequest['context']>;
  readonly requestId: string | null;
}

/** A requested goods line (a receipt line or a `direct` invoice line). */
export interface GoodsLineInput {
  readonly tenantProductRef: string;
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly unitCost: string;
}

/** A goods line at its stored scales, with its line cost (scale 2). */
export interface PricedLine {
  readonly tenantProductRef: string;
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly unitCost: string;
  readonly lineCost: bigint;
}

export const notFound = (): Error => new NotFoundException('Not Found');
export const invalid = (message: string): Error => new BadRequestException({ code: 'validation_error', message });
export const conflict = (code: string, message: string): Error => new ConflictException({ code, message });
export const unprocessable = (code: string, message: string, details?: Body | readonly Body[]): Error =>
  new UnprocessableEntityException({ code, message, ...(details === undefined ? {} : { details }) });
/** RTV-127: what is billed or paid on an older purchase from the start day on has to reach ERPNext, which holds it. */
export const olderPurchaseNeedsPosting = (): Error =>
  unprocessable('posting_off', 'Purchase posting is switched off, so ERPNext would never hear of this document on a purchase from before the books start.');
/** RTV-127: the opening already holds the time before the books start, so nothing new may be dated there. */
export const beforeBooksStart = (start: string): Error =>
  unprocessable('before_books_start', `The books start on ${start} and the opening balances have been sent. Use a date from that day on.`);
export const badToken = (): Error => invalid('pageToken is not a continuation token of this list.');

export const DEFAULT_PAGE_SIZE = 50;
const RECORDED_AT_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** The continuation token schema of a list ordered newest first by (recorded_at, id), bound to its filters. */
export function recordedAtToken<T extends z.ZodRawShape>(list: string, filters: T) {
  return z
    .object({ l: z.literal(list), ...filters, k: z.string().regex(RECORDED_AT_KEY), id: z.string().regex(UUID_RE_I) })
    .strict();
}

/** The stored fields of a priced goods line of the given product facts. */
export function goodsLineFields(
  l: PricedLine,
  products: ReadonlyMap<string, PurchaseProductFacts>,
): { tenantProductRef: string; productName: string; quantity: string; stockingUnit: string; unitCost: string; lineCost: string } {
  return {
    tenantProductRef: l.tenantProductRef,
    productName: products.get(l.tenantProductRef)!.name,
    quantity: l.quantity,
    stockingUnit: l.stockingUnit,
    unitCost: l.unitCost,
    lineCost: fromScaled(l.lineCost, CURRENCY_SCALE),
  };
}

/** The items grouped by `key`, each group in input order. */
export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group === undefined) groups.set(key(item), [item]);
    else group.push(item);
  }
  return groups;
}

const EXTERNAL_ID: Readonly<Record<PurchasePostingKind, (id: string) => string>> = {
  purchase_receipt: goodsReceiptExternalId,
  purchase_invoice: supplierInvoiceExternalId,
  supplier_payment: supplierPaymentExternalId,
  purchase_return: supplierReturnExternalId,
};

/** A unique violation of the named index. */
export function isUniqueViolation(err: unknown, index: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e.code === '23505' && e.constraint === index;
}

/**
 * Exact-decimal checks before any read: a quantity beyond the stock ledger's four decimals is refused, not rounded; a
 * unit cost beyond six decimals too.
 */
export function priceLines(lines: readonly GoodsLineInput[]): PricedLine[] {
  return lines.map((l, i) => {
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
}

/** While purchases are sent to ERPNext, a unit cost with more decimals than the posting feed carries is refused, never rounded. */
export function checkPostedCosts(on: boolean, lines: readonly PricedLine[]): void {
  if (!on) return;
  const i = lines.findIndex((l) => atScale(l.unitCost, POSTED_COST_SCALE) === null);
  if (i >= 0) throw invalid(`lines[${i}].unitCost has more than ${POSTED_COST_SCALE} decimal places, the most the posting feed carries.`);
}

/** The sum of the priced lines' costs, as a currency-scale string. */
export const totalOf = (lines: readonly PricedLine[]): string =>
  fromScaled(
    lines.reduce((sum, l) => sum + l.lineCost, 0n),
    CURRENCY_SCALE,
  );

/** The posting states a document can be billed or paid in: posted, or recorded while posting is still off. */
export function isSettled(postingStatusId: string | null, state: { status: string } | undefined, postingOn: boolean): boolean {
  if (postingStatusId === null) return !postingOn;
  return state !== undefined && (state.status === 'posted' || state.status === 'verified_noop');
}

/** Each purchasing service shares this constructor (Nest reads the injection metadata through the prototype chain). */
@Injectable()
export abstract class PurchasingBase {
  constructor(
    @Inject(PG_POOL) protected readonly pool: Pool,
    protected readonly memberships: MembershipRepository,
  ) {}

  /** A list's continuation token, decoded against its schema (400 for a token of another list), or null. */
  protected decodeToken<T>(token: string | null, schema: z.ZodType<T>): T | null {
    return token === null ? null : decodeOpaque(token, schema, badToken);
  }

  /** One keyset page: `rows` holds up to `limit + 1` rows; the extra one only says that another page follows. */
  protected async keysetPage<R>(
    rows: readonly R[],
    limit: number,
    bodies: (page: readonly R[]) => Promise<Body[]> | Body[],
    token: (last: R) => Record<string, unknown>,
  ): Promise<Body> {
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await bodies(page),
      ...(rows.length > limit && last !== undefined ? { nextPageToken: encodeOpaque(token(last)) } : {}),
    };
  }

  /** A list page: the role check, then `fetch` asked for one row more than the page, with the caller's store scope. */
  protected listPage<R>(
    caller: PurchasingCaller,
    pageSize: number | null,
    fetch: (client: PoolClient, limit: number, scope: StoreScope) => Promise<R[]>,
    bodies: (client: PoolClient, page: readonly R[]) => Promise<Body[]>,
    token: (last: R) => Record<string, unknown>,
  ): Promise<Body> {
    const limit = pageSize ?? DEFAULT_PAGE_SIZE;
    return this.run(caller, async (client) => {
      const { scope } = await this.access(client, caller);
      const rows = await fetch(client, limit + 1, scope);
      return this.keysetPage(rows, limit, (page) => bodies(client, page), token);
    });
  }

  /** One stock movement per goods line at the store (`purchase_receipt` in, `purchase_return` out), keyed to the document. */
  protected moveGoods(
    client: PoolClient,
    caller: Pick<PurchasingCaller, 'tenantId' | 'userId'>,
    storeId: string,
    eventType: 'purchase_receipt' | 'purchase_return',
    eventRefId: string,
    goods: readonly { readonly tenantProductRef: string; readonly quantity: string; readonly stockingUnit: string }[],
  ): Promise<string[]> {
    return appendPurchaseMovements(client, { tenantId: caller.tenantId, storeId, actorUserId: caller.userId, eventType, eventRefId, lines: goods });
  }

  protected run<T>(caller: PurchasingCaller, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: caller.tenantId, isPlatformAdmin: false }, work);
  }

  /**
   * The transaction that records a document. `on` says whether purchase posting is on for the tenant; its lock keeps it
   * so until the commit. When it is on the document gets a place on the posting feed, so the tenant's feed sequence
   * lock is taken before any row lock (RT-456): places are committed in order and the Connector's cursor skips none.
   */
  protected recordDocument<T>(caller: PurchasingCaller, work: (client: PoolClient, on: boolean) => Promise<T>): Promise<T> {
    return this.run(caller, async (client) => {
      return work(client, await this.lockPosting(client, caller.tenantId));
    });
  }

  /** Whether purchase posting is on until the transaction ends, with the locks of `recordDocument`: before any other lock. */
  async lockPosting(client: PoolClient, tenantId: string): Promise<boolean> {
    const on = await postingEnabled(client, tenantId);
    if (on) await lockPostingFeedSequence(client, tenantId);
    return on;
  }

  /** The caller's role and store scope; a non-member is the non-disclosing 404. */
  protected async access(client: PoolClient, caller: PurchasingCaller): Promise<{ role: string; scope: StoreScope }> {
    const role = await findCallerRoleCode(this.memberships, client, { tenantId: caller.tenantId, context: caller.context });
    if (role === null) throw notFound();
    const scope = await callerStoreScope(client, this.memberships, { tenantId: caller.tenantId, context: caller.context });
    return { role, scope };
  }

  /**
   * The store must be inside the caller's store scope (RT-51 D6 / RT-131 `callerStoreScope`): owner and tenant_admin
   * are tenant-wide unless their membership is store-specific, a store_manager covers only its stores.
   */
  protected async requireStore(client: PoolClient, caller: PurchasingCaller, storeId: string, known?: StoreScope): Promise<void> {
    const scope = known ?? (await this.access(client, caller)).scope;
    if (scope.kind !== 'tenant' && !scope.storeIds.includes(storeId.toLowerCase())) throw notFound();
  }

  /** A store in the caller's scope that is live (404 otherwise), and its timezone. */
  protected async liveStore(client: PoolClient, caller: PurchasingCaller, storeId: string, known?: StoreScope): Promise<string> {
    await this.requireStore(client, caller, storeId, known);
    const timezone = await liveStoreTimezone(client, caller.tenantId, storeId);
    if (timezone === null) throw notFound();
    return timezone;
  }

  protected audit(
    client: PoolClient,
    caller: Pick<PurchasingCaller, 'tenantId' | 'userId' | 'requestId'>,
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

  /** The products of the tenant among `ids`; an unknown one is 404, a batch- or serial-tracked one 400. */
  protected async receivableProducts(
    client: PoolClient,
    tenantId: string,
    ids: readonly string[],
  ): Promise<Map<string, PurchaseProductFacts>> {
    const products = await purchaseProductFacts(client, tenantId, ids);
    for (const id of ids) {
      const p = products.get(id);
      if (p === undefined) throw notFound();
      if (p.trackingMode !== 'none') throw invalid('A batch- or serial-tracked product cannot be received in this version.');
    }
    return products;
  }

  /** The store's ERPNext warehouse and every product's ERPNext Item, or 422 `item_not_mapped` when one is missing. */
  protected async goodsErpRefs(
    client: PoolClient,
    storeId: string,
    productIds: readonly string[],
  ): Promise<{ warehouse: string; items: Map<string, string> }> {
    const items = await purchaseItemRefs(client, productIds);
    const warehouse = await purchaseStoreWarehouseRef(client, storeId);
    if (warehouse === null || productIds.some((id) => !items.has(id))) {
      throw unprocessable('item_not_mapped', 'A product has no ERPNext Item, or the store has no ERPNext warehouse.');
    }
    return { warehouse, items };
  }

  /**
   * Write a document's posting intent over its frozen body, read back from its rows once its ERP references are
   * frozen (so the intent's `payloadHash` is exactly what the posting feed offers), link the document to it and,
   * when the document moved stock, its effects. Returns the intent. 422 `item_not_mapped` when a frozen reference is
   * missing.
   */
  protected async emitPosting(
    client: PoolClient,
    tenantId: string,
    doc: { readonly kind: PurchasePostingKind; readonly id: string; readonly storeId: string | null },
    movementIds: readonly string[] = [],
  ): Promise<string> {
    const source = await purchasePostingSource(client, doc.kind, doc.id);
    if (source === null) throw unprocessable('item_not_mapped', 'The document has no frozen ERPNext references.');
    const intent = await insertPurchasePosting(client, {
      tenantId,
      storeId: doc.storeId,
      kind: doc.kind,
      sourceRefId: doc.id,
      sourceSystem: PURCHASE_SOURCE_SYSTEM,
      externalId: EXTERNAL_ID[doc.kind](doc.id),
      payloadHash: source.payloadHash,
    });
    await linkPostingIntent(client, doc.kind, doc.id, intent.id);
    if (movementIds.length > 0) await linkPurchaseEffects(client, intent.id, movementIds);
    return intent.id;
  }

  /** The posting states of the given intents (null ids skipped). */
  protected postingStates(client: PoolClient, ids: readonly (string | null)[]): ReturnType<typeof purchasePostingStates> {
    return purchasePostingStates(
      client,
      ids.flatMap((id) => (id === null ? [] : [id])),
    );
  }
}
