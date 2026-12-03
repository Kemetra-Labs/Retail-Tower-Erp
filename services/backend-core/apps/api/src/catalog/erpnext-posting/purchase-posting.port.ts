/**
 * RT-1691 (W10 I-10b): the `catalog`-owned reads and the one write the purchasing module needs, as a public port of
 * `catalog` (RT-1453). Purchasing must not name `tenant_products`, `erpnext_item_map`, `erpnext_warehouse_map` or
 * `erpnext_posting_status` itself; it asks here, on the caller's client, so the caller's transaction and RLS context
 * stay in force (the transfer precedent: `transfer-posting.port.ts`).
 */
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/** The four purchase posting kinds (posting-feed.yaml 1.19.0-draft, RT-1692). */
export type PurchasePostingKind = "purchase_receipt" | "purchase_invoice" | "supplier_payment" | "purchase_return";

const PURCHASE_KINDS_SQL = "('purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')";

/** What a purchase line needs to know about a product: its name, whether it is live, its tracking mode. */
export interface PurchaseProductFacts {
  readonly name: string;
  readonly live: boolean;
  readonly trackingMode: string;
}

/** productId (lower case) -> facts, for the products of `tenantId` among `ids`. A product of no tenant is absent. */
export async function purchaseProductFacts(
  client: Queryable,
  tenantId: string,
  ids: readonly string[],
): Promise<Map<string, PurchaseProductFacts>> {
  if (ids.length === 0) return new Map();
  const r = await client.query<{ id: string; name: string; live: boolean; tracking_mode: string }>(
    `SELECT id::text AS id, name, retired_at IS NULL AS live, tracking_mode
       FROM tenant_products WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`,
    [tenantId, ids],
  );
  return new Map(r.rows.map((x) => [x.id, { name: x.name, live: x.live, trackingMode: x.tracking_mode }] as const));
}

/** productId -> the confirmed, active ERPNext Item reference. A product with none is absent. */
export async function purchaseItemRefs(client: Queryable, productIds: readonly string[]): Promise<Map<string, string>> {
  if (productIds.length === 0) return new Map();
  const r = await client.query<{ tenant_product_id: string; erpnext_item_ref: string }>(
    `SELECT tenant_product_id::text AS tenant_product_id, erpnext_item_ref FROM erpnext_item_map
      WHERE tenant_product_id = ANY($1::uuid[]) AND state = 'confirmed' AND retired_at IS NULL`,
    [productIds],
  );
  return new Map(r.rows.map((x) => [x.tenant_product_id, x.erpnext_item_ref] as const));
}

/** The active ERPNext stock warehouse of a store, or null when the store has none mapped. */
export async function purchaseStoreWarehouseRef(client: Queryable, storeId: string): Promise<string | null> {
  const r = await client.query<{ erpnext_warehouse_ref: string }>(
    `SELECT erpnext_warehouse_ref FROM erpnext_warehouse_map
      WHERE store_id = $1 AND purpose = 'stock' AND retired_at IS NULL`,
    [storeId],
  );
  return r.rows[0]?.erpnext_warehouse_ref ?? null;
}

/**
 * Insert one purchase posting intent as a `pending` row whose `externalId` is the document's provenance key
 * (`goods_receipt:<id>`, ...). `ON CONFLICT DO NOTHING` on the unique purchase key (migration 0153): a replay returns the
 * existing row with `fresh = false` and writes nothing.
 */
export async function insertPurchasePosting(
  client: Queryable,
  input: {
    readonly tenantId: string;
    readonly storeId: string | null;
    readonly kind: PurchasePostingKind;
    readonly sourceRefId: string;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly payloadHash: string;
  },
): Promise<{ readonly id: string; readonly fresh: boolean }> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
     VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, 'pending')
     ON CONFLICT (tenant_id, external_id) WHERE kind IN ${PURCHASE_KINDS_SQL} DO NOTHING
     RETURNING id`,
    [newId(), input.tenantId, input.storeId, input.kind, input.sourceRefId, input.sourceSystem, input.externalId, input.payloadHash],
  );
  if (inserted.rows[0]) return { id: inserted.rows[0].id, fresh: true };
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM erpnext_posting_status WHERE tenant_id = $1 AND external_id = $2 AND kind IN ${PURCHASE_KINDS_SQL}`,
    [input.tenantId, input.externalId],
  );
  const found = existing.rows[0]?.id;
  if (!found) throw new Error("PurchasePosting: the intent neither inserted nor exists");
  return { id: found, fresh: false };
}

/** The posting state of a purchase posting row, as the Console reports it. */
export interface PurchasePostingRow {
  readonly status: string;
  readonly documentRef: string | null;
  readonly rejectionCategory: string | null;
  readonly updatedAt: Date;
}

/** intentId -> its status, ERPNext document reference (once posted), rejection category and last change. */
export async function purchasePostingStates(
  client: Queryable,
  intentIds: readonly string[],
): Promise<Map<string, PurchasePostingRow>> {
  if (intentIds.length === 0) return new Map();
  const r = await client.query<{
    id: string;
    status: string;
    document_ref: string | null;
    rejection_category: string | null;
    updated_at: Date;
  }>(
    `SELECT id::text AS id, status, document_ref, rejection_category, updated_at
       FROM erpnext_posting_status WHERE id = ANY($1::uuid[]) AND kind IN ${PURCHASE_KINDS_SQL}`,
    [intentIds],
  );
  return new Map(
    r.rows.map(
      (x) =>
        [x.id, { status: x.status, documentRef: x.document_ref, rejectionCategory: x.rejection_category, updatedAt: x.updated_at }] as const,
    ),
  );
}
