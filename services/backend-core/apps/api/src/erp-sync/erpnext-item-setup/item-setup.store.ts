/**
 * RTV-147: the SQL of the item setup tables (0192), on the caller's client in its tenant transaction.
 *
 * `productsSql` is the one place that says where a product stands (`mark`): the feed takes its work from it, and the
 * Console counts and lists it, so the two cannot disagree. A product with a serial number, or whose link a person
 * retired, is never asked about until a person asks again.
 *
 * A product whose created Item is linked is asked about only when a person asks again (RTV-149: ERPNext went back to an
 * older copy and the Item may be gone). It is offered as it was when the Item was made, with the linked code.
 */
import { runWithTenantContext, sameSaleUnitSql } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { MAX_IDENTIFIERS, productIdentifiersJsonSql, tenantProductsRelationSql } from "../../catalog";
import { stockedUnitsJsonSql } from "../../inventory";
import type { Creation, FoundItem, HeldReason, OfferedLine, OfferedProduct } from "./item-setup.rules";

export type ItemSetupMode = "off" | "check" | "create";

/** `linked`, `suggested`, `waiting` (to be looked up), `ready` (to be created), or why a person must decide. */
export type Mark = "linked" | "suggested" | "waiting" | "ready" | `needs:${string}`;

/**
 * RTV-149: whether Retail Tower can make the linked Item of product `p` (link `l`, state `s`) again, as the request to
 * create needs it: a link to an Item it created, under the product's own code, with one clear unit recorded when it did,
 * and the same tracking now. Never NULL.
 */
const CAN_BE_MADE_AGAIN = `COALESCE(
  l.state = 'confirmed' AND l.suggestion_source = 'created'
  AND l.erpnext_item_ref ~ ('^RT-' || p.id::text || '(-([2-9]|[1-9][0-9]))?$')
  AND jsonb_array_length(s.product -> 'units') > 0
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(s.product -> 'units') AS u(unit)
                   WHERE NOT ${sameSaleUnitSql("u.unit", "(s.product -> 'units' ->> 0)")})
  AND (s.product ->> 'trackingMode', s.product -> 'expiryRequired')
      IS NOT DISTINCT FROM (p.tracking_mode, to_jsonb(p.expiry_required)), false)`;

/** A person asked again about such a link, and no answer came since. */
const ASKED_AGAIN_FOR_LINK = `(${CAN_BE_MADE_AGAIN} AND COALESCE(s.asked_at > s.checked_at, false))`;

export interface MissingItem {
  readonly productId: string;
  readonly name: string;
  readonly itemCode: string;
  readonly canBeMadeAgain: boolean;
}

/** The confirmed links whose Item code is not among `erpItems`, every Item code of the ERPNext site (RTV-149). */
export async function linkedItemsMissingFrom(
  client: PoolClient,
  tenantId: string,
  erpItems: readonly string[],
): Promise<MissingItem[]> {
  // ERPNext compares codes without case.
  const r = await client.query<MissingItem>(
    `SELECT p.id::text AS "productId", p.name, l.erpnext_item_ref AS "itemCode",
            p.retired_at IS NULL AND p.is_active AND ${CAN_BE_MADE_AGAIN} AS "canBeMadeAgain"
       FROM erpnext_item_map l
       JOIN ${tenantProductsRelationSql("p")} ON p.tenant_id = l.tenant_id AND p.id = l.tenant_product_id
       LEFT JOIN erpnext_item_setup_products s ON s.tenant_id = l.tenant_id AND s.product_id = l.tenant_product_id
      WHERE l.tenant_id = $1::uuid AND l.retired_at IS NULL AND l.state = 'confirmed'
        AND lower(l.erpnext_item_ref) NOT IN (SELECT lower(x) FROM unnest($2::text[]) AS x)
      ORDER BY p.name, p.id`,
    [tenantId, erpItems],
  );
  return r.rows;
}

/**
 * The live products of the tenant `$1`, whose stock-holding stores are `$2` (uuid[]). `product` is what would be offered
 * now, or null for a serial or linked product that nobody asked about again. `OFFSET 0` keeps the planner from computing it once per use.
 */
const productsSql = (only = ""): string => `
  SELECT p.id, p.name, c.product, l.erpnext_item_ref AS item_ref, s.candidates, s.checked_at, s.asked_at, s.unit AS chosen_unit,
         CASE
           WHEN l.state = 'confirmed' AND l.suggestion_source = 'created'
                AND (s.product ->> 'trackingMode', s.product -> 'expiryRequired')
                    IS DISTINCT FROM (p.tracking_mode, to_jsonb(p.expiry_required)) THEN 'needs:tracking_changed'
           WHEN ${ASKED_AGAIN_FOR_LINK} THEN 'ready'
           WHEN l.state = 'confirmed' AND l.suggestion_source = 'created' AND s.outcome = 'held' THEN 'needs:' || s.reason
           WHEN l.state = 'confirmed' THEN 'linked'
           WHEN l.state = 'suggested' THEN 'suggested'
           WHEN p.tracking_mode = 'serial' THEN 'needs:serial_tracked'
           WHEN r.retired_at IS NOT NULL AND (s.asked_at IS NULL OR s.asked_at <= r.retired_at) THEN 'needs:link_retired'
           WHEN jsonb_array_length(c.product -> 'identifiers') > ${MAX_IDENTIFIERS} THEN 'needs:too_many_codes'
           WHEN s.outcome IS NULL OR s.outcome NOT IN ('none', 'held') OR s.asked_at > s.checked_at
                OR s.product IS DISTINCT FROM c.product THEN 'waiting'
           WHEN s.outcome = 'held' THEN 'needs:' || s.reason
           WHEN c.product -> 'units' = '[]'::jsonb THEN 'needs:unit_unknown'
           WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(c.product -> 'units') AS u(unit)
                         WHERE NOT ${sameSaleUnitSql("u.unit", "(c.product -> 'units' ->> 0)")}) THEN 'needs:units_differ'
           ELSE 'ready'
         END AS mark
    FROM ${tenantProductsRelationSql("p")}
    LEFT JOIN erpnext_item_setup_products s ON s.tenant_id = p.tenant_id AND s.product_id = p.id
    LEFT JOIN erpnext_item_map l ON l.tenant_id = p.tenant_id AND l.tenant_product_id = p.id AND l.retired_at IS NULL
    LEFT JOIN (SELECT tenant_product_id, max(retired_at) AS retired_at FROM erpnext_item_map
                WHERE tenant_id = $1::uuid AND retired_at IS NOT NULL GROUP BY tenant_product_id) r
           ON r.tenant_product_id = p.id AND l.id IS NULL
   CROSS JOIN LATERAL (
     SELECT CASE WHEN ${ASKED_AGAIN_FOR_LINK} THEN s.product
                 WHEN l.id IS NULL AND p.tracking_mode <> 'serial' THEN jsonb_build_object(
              'name', p.name,
              'identifiers', ${productIdentifiersJsonSql("p")},
              'trackingMode', p.tracking_mode,
              'expiryRequired', p.expiry_required,
              'units', COALESCE(${stockedUnitsJsonSql("$1::uuid", "$2::uuid[]", "p.id")},
                                CASE WHEN s.unit IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(s.unit) END)
            ) END AS product
     OFFSET 0) c
   WHERE p.tenant_id = $1::uuid AND p.retired_at IS NULL AND p.is_active ${only}`;

export function inTenant<T>(pool: Pool, tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runWithTenantContext(pool, { tenantId, isPlatformAdmin: false }, work);
}

/**
 * One report, pull, setting change or wish of a tenant at a time. What is compared later (`requested_at`, `checked_at`,
 * `asked_at`) is `clock_timestamp()` under this lock, not the start of a transaction that may have waited for it.
 */
export async function lockItemSetup(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('erpnext-item-setup:' || $1::text, 0))`, [tenantId]);
}

export interface ItemSetupSetting {
  readonly mode: ItemSetupMode;
  readonly approvedBy: string | null;
  readonly approvedAt: Date | null;
}

export async function readSetting(client: PoolClient, tenantId: string): Promise<ItemSetupSetting> {
  const r = await client.query<{ mode: ItemSetupMode; approved_by: string | null; approved_at: Date | null }>(
    `SELECT mode, approved_by::text AS approved_by, approved_at FROM erpnext_item_setup_settings WHERE tenant_id = $1::uuid`,
    [tenantId],
  );
  const row = r.rows[0];
  return { mode: row?.mode ?? "off", approvedBy: row?.approved_by ?? null, approvedAt: row?.approved_at ?? null };
}

/** `create` is approved by its writer; RLS lets only a platform admin's transaction write it. */
export async function writeSetting(client: PoolClient, tenantId: string, mode: ItemSetupMode, actor: string): Promise<void> {
  await client.query(
    `INSERT INTO erpnext_item_setup_settings (tenant_id, mode, changed_by, approved_by, approved_at)
     VALUES ($1::uuid, $2, $3::uuid, CASE WHEN $2 = 'create' THEN $3::uuid END, CASE WHEN $2 = 'create' THEN now() END)
     ON CONFLICT (tenant_id) DO UPDATE SET mode = EXCLUDED.mode, changed_by = EXCLUDED.changed_by, changed_at = now(),
                                           approved_by = EXCLUDED.approved_by, approved_at = EXCLUDED.approved_at`,
    [tenantId, mode, actor],
  );
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface SetupRequest {
  readonly id: string;
  readonly kind: "look" | "create";
  readonly status: "open" | "expired" | "completed" | "failed";
  readonly lines: readonly OfferedLine[];
  readonly requestedAt: Date;
  readonly expiresAt: Date;
  readonly reportedAt: Date | null;
  readonly failureCode: string | null;
  readonly reportHash: string | null;
  /** Who approved creation; null for a `look`. */
  readonly approvedBy: string | null;
}

const REQUEST_COLUMNS = `id::text AS id, kind, status, lines, requested_at AS "requestedAt", expires_at AS "expiresAt",
  reported_at AS "reportedAt", failure_code AS "failureCode", report_hash AS "reportHash", approved_by::text AS "approvedBy"`;

/** The open request, expired first when its time passed or when it may not go on (`allowCreate`). */
export async function openRequest(client: PoolClient, tenantId: string, allowCreate: boolean): Promise<SetupRequest | null> {
  await client.query(
    `UPDATE erpnext_item_setup_requests SET status = 'expired'
      WHERE tenant_id = $1::uuid AND status = 'open' AND (expires_at <= now() OR (kind = 'create' AND NOT $2::boolean))`,
    [tenantId, allowCreate],
  );
  const r = await client.query<SetupRequest>(
    `SELECT ${REQUEST_COLUMNS} FROM erpnext_item_setup_requests WHERE tenant_id = $1::uuid AND status = 'open'`,
    [tenantId],
  );
  return r.rows[0] ?? null;
}

export async function lockRequest(client: PoolClient, tenantId: string, id: string): Promise<SetupRequest | null> {
  const r = await client.query<SetupRequest>(
    `SELECT ${REQUEST_COLUMNS} FROM erpnext_item_setup_requests WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
    [tenantId, id],
  );
  return r.rows[0] ?? null;
}

/** The kind of the newest request, and whether the newest report failed less than `pauseMinutes` ago. */
export async function lastRequest(
  client: PoolClient,
  tenantId: string,
  pauseMinutes: number,
): Promise<{ readonly kind: "look" | "create" | null; readonly paused: boolean }> {
  const r = await client.query<{ kind: "look" | "create" | null; paused: boolean }>(
    `SELECT (SELECT kind FROM erpnext_item_setup_requests WHERE tenant_id = $1::uuid
              ORDER BY requested_at DESC, id DESC LIMIT 1) AS kind,
            COALESCE((SELECT status = 'failed' AND reported_at > now() - make_interval(mins => $2)
                        FROM erpnext_item_setup_requests WHERE tenant_id = $1::uuid AND reported_at IS NOT NULL
                       ORDER BY reported_at DESC LIMIT 1), false) AS paused`,
    [tenantId, pauseMinutes],
  );
  return r.rows[0]!;
}

export async function insertRequest(
  client: PoolClient,
  input: {
    readonly id: string;
    readonly tenantId: string;
    readonly kind: "look" | "create";
    readonly lines: readonly OfferedLine[];
    readonly approvedBy: string | null;
    readonly ttlMinutes: number;
  },
): Promise<SetupRequest> {
  const r = await client.query<SetupRequest>(
    `INSERT INTO erpnext_item_setup_requests (id, tenant_id, kind, lines, approved_by, requested_at, expires_at)
     SELECT $1, $2, $3, $4::jsonb, $5, t.at, t.at + make_interval(mins => $6) FROM (SELECT clock_timestamp() AS at) t
     RETURNING ${REQUEST_COLUMNS}`,
    [input.id, input.tenantId, input.kind, JSON.stringify(input.lines), input.approvedBy, input.ttlMinutes],
  );
  return r.rows[0]!;
}

/** Looks older than 30 days go; a `create` request stays as the record of what was asked. */
export async function pruneLooks(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `DELETE FROM erpnext_item_setup_requests
      WHERE tenant_id = $1::uuid AND kind = 'look' AND status <> 'open' AND requested_at < now() - interval '30 days'`,
    [tenantId],
  );
}

export async function closeRequest(
  client: PoolClient,
  input: {
    readonly id: string;
    readonly outcome: "completed" | "failed";
    readonly observedAt: string;
    readonly failureCode: string | null;
    readonly hash: string;
  },
): Promise<Date> {
  const r = await client.query<{ reported_at: Date }>(
    `UPDATE erpnext_item_setup_requests
        SET status = $2, reported_at = now(), observed_at = $3::timestamptz, failure_code = $4, report_hash = $5
      WHERE id = $1::uuid RETURNING reported_at`,
    [input.id, input.outcome, input.observedAt, input.failureCode, input.hash],
  );
  return r.rows[0]!.reported_at;
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

/** The next products to look up (`waiting`) or to create (`ready`), the longest unchecked first. `itemRef`: the link's. */
export async function nextProducts(
  client: PoolClient,
  scope: ProductScope,
  mark: "waiting" | "ready",
  limit: number,
): Promise<(OfferedLine & { readonly itemRef: string | null })[]> {
  const r = await client.query<OfferedLine & { itemRef: string | null }>(
    `SELECT id::text AS "productRef", product, item_ref AS "itemRef" FROM (${productsSql()}) x
      WHERE mark = $3 ORDER BY checked_at NULLS FIRST, id LIMIT $4`,
    [scope.tenantId, scope.storeIds, mark, limit],
  );
  return r.rows;
}

export interface ProductScope {
  readonly tenantId: string;
  /** Every stock-holding store of the tenant: a product's unit is recorded per store. */
  readonly storeIds: readonly string[];
}

export interface ProductNow {
  readonly product: OfferedProduct | null;
  readonly mark: Mark;
  readonly askedAt: Date | null;
  readonly checkedAt: Date | null;
  /** The code of its active link, or null. */
  readonly itemRef: string | null;
}

/** Where the named products stand now; a retired or inactive one is absent. */
export async function productsNow(client: PoolClient, scope: ProductScope, ids: readonly string[]): Promise<Map<string, ProductNow>> {
  const r = await client.query<ProductNow & { id: string }>(
    `SELECT id::text AS id, product, mark, asked_at AS "askedAt", checked_at AS "checkedAt", item_ref AS "itemRef"
       FROM (${productsSql("AND p.id = ANY($3::uuid[])")}) x`,
    [scope.tenantId, scope.storeIds, ids],
  );
  return new Map(r.rows.map((x) => [x.id, x]));
}

/** product → how many Items made for it a person retired: the next one needs another code. */
export async function retiredCreatedItems(client: PoolClient, tenantId: string, ids: readonly string[]): Promise<Map<string, number>> {
  const r = await client.query<{ id: string; n: number }>(
    `SELECT tenant_product_id::text AS id, count(DISTINCT erpnext_item_ref)::int AS n FROM erpnext_item_map
      WHERE tenant_id = $1::uuid AND tenant_product_id = ANY($2::uuid[]) AND retired_at IS NOT NULL
        AND (erpnext_item_ref = 'RT-' || tenant_product_id OR erpnext_item_ref LIKE 'RT-' || tenant_product_id || '-%')
      GROUP BY tenant_product_id`,
    [tenantId, ids],
  );
  return new Map(r.rows.map((x) => [x.id, x.n]));
}

/** product → the newest `create` request that held it: who approved it, and the product as it was. */
export async function newestCreations(client: PoolClient, tenantId: string, ids: readonly string[]): Promise<Map<string, Creation>> {
  if (ids.length === 0) return new Map();
  const r = await client.query<{ id: string; approvedBy: string; product: OfferedProduct }>(
    `SELECT DISTINCT ON (line ->> 'productRef') line ->> 'productRef' AS id, q.approved_by::text AS "approvedBy", line -> 'product' AS product
       FROM erpnext_item_setup_requests q CROSS JOIN LATERAL jsonb_array_elements(q.lines) AS line
      WHERE q.tenant_id = $1::uuid AND q.kind = 'create' AND line ->> 'productRef' = ANY($2::text[])
      ORDER BY line ->> 'productRef', q.requested_at DESC, q.id DESC`,
    [tenantId, ids],
  );
  return new Map(r.rows.map((x) => [x.id, x]));
}

/** Item code (as ERPNext compares it: any case) → the products that hold it with an active link. */
export async function holdersOfItems(client: PoolClient, tenantId: string, itemCodes: readonly string[]): Promise<Map<string, Set<string>>> {
  const holders = new Map<string, Set<string>>();
  if (itemCodes.length === 0) return holders;
  const r = await client.query<{ code: string; id: string }>(
    `SELECT erpnext_item_ref AS code, tenant_product_id::text AS id FROM erpnext_item_map
      WHERE tenant_id = $1::uuid AND retired_at IS NULL AND lower(erpnext_item_ref) = ANY(SELECT lower(x) FROM unnest($2::text[]) AS x)`,
    [tenantId, itemCodes],
  );
  for (const row of r.rows) addHolder(holders, row.code, row.id);
  return holders;
}

export function addHolder(holders: Map<string, Set<string>>, itemCode: string, productId: string): void {
  const key = itemCode.toLowerCase();
  holders.set(key, (holders.get(key) ?? new Set()).add(productId));
}

export interface ProductAnswer {
  readonly productId: string;
  readonly outcome: "none" | "linked" | "suggested" | "held" | "not_reached";
  readonly reason: HeldReason | null;
  readonly product: OfferedProduct;
  readonly candidates: readonly FoundItem[];
}

export async function saveAnswers(client: PoolClient, tenantId: string, answers: readonly ProductAnswer[]): Promise<void> {
  await client.query(
    `INSERT INTO erpnext_item_setup_products (tenant_id, product_id, outcome, reason, product, candidates, checked_at)
     SELECT $1::uuid, a."productId", a.outcome, a.reason, a.product, a.candidates, clock_timestamp()
       FROM jsonb_to_recordset($2::jsonb) AS a("productId" uuid, outcome text, reason text, product jsonb, candidates jsonb)
     ON CONFLICT (tenant_id, product_id) DO UPDATE
       SET outcome = EXCLUDED.outcome, reason = EXCLUDED.reason, product = EXCLUDED.product,
           candidates = EXCLUDED.candidates, checked_at = EXCLUDED.checked_at`,
    [tenantId, JSON.stringify(answers)],
  );
}

/** A person asks for a new look, or chooses a unit. False when one of the products is not the tenant's. */
export async function recordPersonsWish(
  client: PoolClient,
  input: { readonly tenantId: string; readonly productIds: readonly string[]; readonly actor: string; readonly unit: string | null },
): Promise<boolean> {
  const [columns, values, sets] =
    input.unit === null
      ? ["asked_by, asked_at", "$3::uuid, clock_timestamp()", "asked_by = EXCLUDED.asked_by, asked_at = EXCLUDED.asked_at"]
      : [
          "unit, unit_chosen_by, unit_chosen_at",
          "$4, $3::uuid, now()",
          "unit = EXCLUDED.unit, unit_chosen_by = EXCLUDED.unit_chosen_by, unit_chosen_at = EXCLUDED.unit_chosen_at",
        ];
  const r = await client.query(
    `INSERT INTO erpnext_item_setup_products (tenant_id, product_id, ${columns})
     SELECT p.tenant_id, p.id, ${values} FROM ${tenantProductsRelationSql("p")}
      WHERE p.tenant_id = $1::uuid AND p.id = ANY($2::uuid[]) AND p.retired_at IS NULL
     ON CONFLICT (tenant_id, product_id) DO UPDATE SET ${sets}`,
    [input.tenantId, input.productIds, input.actor, ...(input.unit === null ? [] : [input.unit])],
  );
  return r.rowCount === input.productIds.length;
}

// ---------------------------------------------------------------------------
// The Console's reads
// ---------------------------------------------------------------------------

/** mark → number of products. */
export async function countMarks(client: PoolClient, scope: ProductScope): Promise<Map<Mark, number>> {
  const r = await client.query<{ mark: Mark; n: number }>(
    `SELECT mark, count(*)::int AS n FROM (${productsSql()}) x GROUP BY mark ORDER BY n DESC, mark`,
    [scope.tenantId, scope.storeIds],
  );
  return new Map(r.rows.map((x) => [x.mark, x.n]));
}

/** The newest report: what it said and when. */
export async function newestReport(
  client: PoolClient,
  tenantId: string,
): Promise<{ readonly at: Date; readonly outcome: "completed" | "failed"; readonly failureCode: string | null } | null> {
  const r = await client.query<{ at: Date; outcome: "completed" | "failed"; failureCode: string | null }>(
    `SELECT reported_at AS at, status AS outcome, failure_code AS "failureCode" FROM erpnext_item_setup_requests
      WHERE tenant_id = $1::uuid AND reported_at IS NOT NULL ORDER BY reported_at DESC, id DESC LIMIT 1`,
    [tenantId],
  );
  return r.rows[0] ?? null;
}

/** Whether the Connector ever answered about a product. */
export async function anyAnswer(client: PoolClient, tenantId: string): Promise<boolean> {
  const r = await client.query(`SELECT 1 FROM erpnext_item_setup_products WHERE tenant_id = $1::uuid AND checked_at IS NOT NULL LIMIT 1`, [
    tenantId,
  ]);
  return r.rowCount === 1;
}

export interface ListedProduct {
  readonly id: string;
  readonly name: string;
  readonly mark: Mark;
  readonly itemRef: string | null;
  readonly units: readonly string[] | null;
  readonly chosenUnit: string | null;
  readonly candidates: readonly FoundItem[] | null;
  readonly checkedAt: Date | null;
}

/** One page by name, then id. `marks` is a LIKE pattern (`needs:%`) or one mark. */
export async function listProducts(
  client: PoolClient,
  scope: ProductScope,
  page: { readonly marks: string | null; readonly after: { readonly name: string; readonly id: string } | null; readonly limit: number },
): Promise<ListedProduct[]> {
  const r = await client.query<ListedProduct>(
    `SELECT id::text AS id, name, mark, item_ref AS "itemRef", product -> 'units' AS units, chosen_unit AS "chosenUnit", candidates,
            checked_at AS "checkedAt"
       FROM (${productsSql("AND ($4::text IS NULL OR (p.name, p.id) > ($4::text, $5::uuid))")}) x
      WHERE $3::text IS NULL OR mark LIKE $3::text
      ORDER BY name, id LIMIT $6`,
    [scope.tenantId, scope.storeIds, page.marks, page.after?.name ?? null, page.after?.id ?? null, page.limit],
  );
  return r.rows;
}
