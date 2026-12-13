/**
 * Jira RT-451 slice S3 — capture tracking, the database side (migration 0089;
 * `pos-sales/sales.yaml` 1.21.0-draft `captureSale`; captain decision RT-451
 * comment 16262). Every function runs on the capture's tenant-context
 * transaction client (FORCE RLS):
 *
 *   - {@link readTrackedSellingOn}: tracked selling is on only while the
 *     deployment gate AND the tenant's switch (0086) are on (OD-T1). While it
 *     is off no line is classified and a sent `tracking` is stored as
 *     provenance only (OD-T4; comment 16269).
 *   - {@link lockProductProfiles}: the per-product capture/profile lock
 *     (RT-451 comment 11790). Under READ COMMITTED the first sale line of a
 *     product and a Tracking Profile change could both commit without either
 *     seeing the other. Capture takes the product's key SHARED, the profile
 *     setter EXCLUSIVE, both before they probe, so only one of the two
 *     commits against the state the other would change: a capture that
 *     follows a profile change reads the new profile, and a profile change
 *     that follows a capture sees its line and is `tracking_profile_locked`.
 *   - {@link classifyCaptureLines}: reads the facts of each line and applies
 *     the G7-9 rules (`capture-tracking.rules.ts`).
 *   - {@link writeSaleLineFindings}: appends the row-2 and row-3 findings,
 *     one per (line, kind, cause).
 *   - {@link prepareCaptureTracking}: the capture's pre-header step that runs
 *     the three reads above in order (moved here from `sales.service.ts`,
 *     RT-1295, unchanged).
 */
import type { PoolClient } from "pg";

import type { CaptureSaleLineDto, CaptureSaleRequestDto } from "../dto/capture-sale-request.dto";
import { readTrackedSellingOn, writeSaleLineFindings } from "../../inventory";
import { lockProductProfiles, productTrackingProfiles } from "../../catalog";
import type { SaleErpPort } from "../sale-erp.port";
import {
  classifyCapturedLine,
  saleTrackingStatus,
  type CapturedIdentityFacts,
  type LineClassification,
} from "./capture-tracking.rules";

/** The sale being classified, as stored by the capture. */
interface ClassifiedSale {
  readonly tenantId: string;
  readonly storeId: string;
  /** The sale's stored business date (`YYYY-MM-DD`). */
  readonly businessDate: string;
  /** The sale's `occurredAt` (holds are judged at it). */
  readonly occurredAt: string;
  readonly lines: ReadonlyArray<CaptureSaleLineDto>;
}

interface ProductRow {
  readonly id: string;
  readonly tracking_mode: string;
  readonly expiry_required: boolean;
}

interface IdentityRow {
  readonly id: string;
  readonly product_id: string;
  readonly expiry_date: string | null;
}

interface HoldRow {
  readonly identity_id: string;
  readonly kind: "quality_hold" | "recall_hold";
  readonly id: string;
}

/** Classify every line of a first capture (tracked selling on); one result per line, in order. */
async function classifyCaptureLines(
  client: PoolClient,
  sale: ClassifiedSale,
  erp: SaleErpPort,
): Promise<LineClassification[]> {
  // The wire accepts any UUID case; Postgres answers lowercase, so every key
  // is compared lowercase (the stored snapshot keeps the value as sent).
  const productIds = uniq(sale.lines.map((l) => lower(l.tenantProductRef)));
  const identityIds = uniq(sale.lines.map((l) => lower(l.tracking?.identityId)));
  const validationIds = uniq(sale.lines.map((l) => lower(l.tracking?.validationId)));

  const products: Map<string, ProductRow> = await productTrackingProfiles(client, productIds);
  // Batch identities only, as the TLV and the lot lookup: a serial identity
  // is never a lot (Q11), so it reads as unknown.
  const identities = await byId<IdentityRow>(
    client,
    `SELECT i.id::text AS id, i.tenant_product_ref::text AS product_id, i.expiry_date::text AS expiry_date
       FROM tracking_identities i
      WHERE i.tenant_id = $1 AND i.id = ANY($2::uuid[]) AND i.kind = 'batch'`,
    [sale.tenantId, identityIds],
  );
  // RT-1463: whether each found identity has an ERPNext edge map is read through the ERP side's port (it owns
  // `erpnext_tracking_map`); it is the former `EXISTS` on the same tenant and identity.
  const withEdgeMap = await erp.identitiesWithEdgeMap(client, sale.tenantId, [...identities.keys()]);
  // An accepted TLV record of this tenant and store; its identity is matched per line.
  const validations = await byId<{ id: string; identity_id: string }>(
    client,
    `SELECT id::text AS id, resolved_identity_id::text AS identity_id
       FROM tracked_line_validations
      WHERE tenant_id = $1 AND store_id = $2 AND id = ANY($3::uuid[]) AND outcome = 'accepted'`,
    [sale.tenantId, sale.storeId, validationIds],
  );
  const holds = await activeHoldsAt(client, sale.tenantId, identityIds, sale.occurredAt);

  return sale.lines.map((line) => {
    const productId = lower(line.tenantProductRef);
    const product = productId === undefined ? undefined : products.get(productId);
    const tracking = line.tracking;
    const identityId = lower(tracking?.identityId);
    const validationId = lower(tracking?.validationId);
    const identityRow = identityId === undefined ? undefined : identities.get(identityId);
    const identity: CapturedIdentityFacts | null =
      identityRow === undefined
        ? null
        : { productId: identityRow.product_id, expiryDate: identityRow.expiry_date, hasEdgeMap: withEdgeMap.has(identityRow.id) };
    const validation = validationId === undefined ? undefined : validations.get(validationId);
    const lineHolds = identityId === undefined ? undefined : holds.get(identityId);
    return classifyCapturedLine({
      productId: productId ?? null,
      trackingMode: product?.tracking_mode ?? null,
      expiryRequired: product?.expiry_required ?? false,
      hasTracking: tracking !== undefined,
      identity,
      validationSent: validationId !== undefined,
      validationMatches: validation !== undefined && validation.identity_id === identityId,
      qualityHoldId: lineHolds?.quality_hold ?? null,
      recallHoldId: lineHolds?.recall_hold ?? null,
      businessDate: sale.businessDate,
    });
  });
}

/**
 * The holds of each identity active at `at`: placed at or before it and not
 * released by then. One per kind (the latest placed), since a finding is one
 * per (line, kind, cause).
 */
async function activeHoldsAt(
  client: PoolClient,
  tenantId: string,
  identityIds: ReadonlyArray<string>,
  at: string,
): Promise<Map<string, { quality_hold?: string; recall_hold?: string }>> {
  const out = new Map<string, { quality_hold?: string; recall_hold?: string }>();
  if (identityIds.length === 0) return out;
  const r = await client.query<HoldRow>(
    `SELECT DISTINCT ON (tracking_identity_id, kind)
            tracking_identity_id::text AS identity_id, kind, id::text AS id
       FROM tracking_holds
      WHERE tenant_id = $1 AND tracking_identity_id = ANY($2::uuid[])
        AND placed_at <= $3::timestamptz AND (released_at IS NULL OR released_at > $3::timestamptz)
      ORDER BY tracking_identity_id, kind, placed_at DESC, id DESC`,
    [tenantId, identityIds, at],
  );
  for (const row of r.rows) {
    out.set(row.identity_id, { ...out.get(row.identity_id), [row.kind]: row.id });
  }
  return out;
}

/** Moved to inventory (RT-1463), which owns `sale_line_findings`; re-exported for the capture. */
export { writeSaleLineFindings };

function lower(value: string | undefined): string | undefined {
  return value?.toLowerCase();
}

function uniq(values: ReadonlyArray<string | undefined>): string[] {
  return [...new Set(values.filter((v): v is string => v !== undefined))];
}

async function byId<T extends { readonly id: string }>(
  client: PoolClient,
  sql: string,
  params: ReadonlyArray<unknown>,
): Promise<Map<string, T>> {
  const last = params[params.length - 1];
  if (Array.isArray(last) && last.length === 0) return new Map();
  const r = await client.query<T>(sql, params as unknown[]);
  return new Map(r.rows.map((row) => [row.id, row]));
}

/** RT-451 S3: what a capture knows about tracking before it writes the header. */
export interface CaptureTracking {
  /** Tracked selling (gate AND tenant switch) is on. */
  readonly on: boolean;
  /** The sale's business date (`YYYY-MM-DD`), as the header stores it; "" while off (unused). */
  readonly businessDate: string;
  /** Each line's G7-9 class, in line order (all null while off). */
  readonly classes: ReadonlyArray<LineClassification>;
  /** The sale's `tracking_status`. */
  readonly status: "tracked" | "tracking_unresolved" | null;
}

/**
 * RT-451 S3: read the tracked-selling state, take the per-product
 * capture/profile lock (SHARED, comment 11790) for every product the sale
 * names, then classify the lines while tracked selling is on. Runs before the
 * header insert, so a replay takes the same shared lock and reads, and writes
 * nothing. While off nothing is classified (OD-T4; comment 16269): a tracked
 * product's line, with or without `tracking`, is an ordinary line, and a sent
 * `tracking` is stored as received (provenance), never refused.
 */
export async function prepareCaptureTracking(
  client: PoolClient,
  capture: {
    readonly tenantId: string;
    readonly storeId: string;
    readonly storeTimezone: string;
    readonly body: CaptureSaleRequestDto;
  },
  erp: SaleErpPort,
): Promise<CaptureTracking> {
  const { tenantId, storeId, body } = capture;
  await lockProductProfiles(
    client,
    tenantId,
    body.lines.flatMap((l) => (l.tenantProductRef === undefined ? [] : [l.tenantProductRef])),
    "shared",
  );
  const on = await readTrackedSellingOn(client, tenantId);
  if (!on) {
    // Off: no line is classified, so no business date or fact is read.
    return { on, businessDate: "", classes: body.lines.map(() => ({ trackingClass: null })), status: null };
  }
  // The header's business date (the same expression `insertSaleHeader` stores).
  const date = await client.query<{ business_date: string }>(
    `SELECT ($1::timestamptz AT TIME ZONE $2)::date::text AS business_date`,
    [body.occurredAt, capture.storeTimezone],
  );
  const businessDate = date.rows[0]!.business_date;
  const classes = await classifyCaptureLines(client, {
    tenantId,
    storeId,
    businessDate,
    occurredAt: body.occurredAt,
    lines: body.lines,
  }, erp);
  return { on, businessDate, classes, status: saleTrackingStatus(classes) };
}
