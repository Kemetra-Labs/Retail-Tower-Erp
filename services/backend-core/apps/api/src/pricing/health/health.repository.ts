/**
 * RTV-20 B5 — the reads behind Pricing Health (0121 revisions, 0163 device state and clock incidents),
 * on the caller's client in its tenant transaction, with an explicit `tenant_id` predicate everywhere.
 */
import type { PricingSaleFindingKind } from "@data-pulse-2/db/schema";
import type { PoolClient } from "pg";

import { earliestActivations } from "../change-sets/price-change-set-publication-status";

import { ROLLED_BACK_SHOWN_DAYS, type DeviceFacts } from "./device-health";

export interface StoreRevisions {
  readonly headRevision: number | null;
  readonly criticalRevision: number | null;
}

export async function storeRevisions(client: PoolClient, tenantId: string, storeId: string): Promise<StoreRevisions> {
  const r = await client.query<{ head: string | null; critical: string | null }>(
    `SELECT (SELECT revision_no::text FROM pricing_revision_stores
              WHERE tenant_id = $1::uuid AND store_id = $2::uuid
              ORDER BY revision_no DESC LIMIT 1) AS head,
            (SELECT s.revision_no::text FROM pricing_revision_stores s
               JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
              WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND r.critical
              ORDER BY s.revision_no DESC LIMIT 1) AS critical`,
    [tenantId, storeId],
  );
  const { head, critical } = r.rows[0]!;
  return { headRevision: asNumber(head), criticalRevision: asNumber(critical) };
}

/** Revisions read at a time, newest first: the first one in effect ends the search. */
const ACTIVATION_PAGE = 20;

export interface StoreActivationStatus {
  readonly inEffectRevision: number | null;
  readonly atRiskRevision: number | null;
}

/**
 * The newest revision after `afterRevision` that has already changed a price in the Store, and the
 * newest upcoming revision activating within `(nowMs, nowMs + warnLeadMs]` (spec 043 §6.4).
 */
export async function storeActivationStatus(
  client: PoolClient,
  tenantId: string,
  storeId: string,
  afterRevision: number,
  nowMs: number,
  warnLeadMs: number,
): Promise<StoreActivationStatus> {
  let below: string | null = null;
  let inEffectRevision: number | null = null;
  let atRiskRevision: number | null = null;
  const warnLimitMs = nowMs + warnLeadMs;
  for (;;) {
    const page: { rows: { revision_no: string; id: string; version: number }[] } = await client.query(
      `SELECT r.revision_no::text AS revision_no, c.id::text AS id, c.version
         FROM pricing_revision_stores s
         JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
         JOIN change_sets c ON c.tenant_id = r.tenant_id AND c.id = r.change_set_id
        WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.revision_no > $3::bigint
          AND ($4::bigint IS NULL OR s.revision_no < $4::bigint)
        ORDER BY s.revision_no DESC
        LIMIT $5`,
      [tenantId, storeId, afterRevision, below, ACTIVATION_PAGE],
    );
    const sets = page.rows.map((row) => ({ id: row.id, version: row.version, revisionNo: Number(row.revision_no) }));
    const inStore = await earliestActivations(client, tenantId, sets, storeId);
    for (const set of sets) {
      const at = inStore.get(set.id);
      if (at === undefined) continue;
      if (at <= nowMs && inEffectRevision === null) inEffectRevision = set.revisionNo;
      else if (at > nowMs && at <= warnLimitMs && atRiskRevision === null) atRiskRevision = set.revisionNo;
      if (inEffectRevision !== null && atRiskRevision !== null) return { inEffectRevision, atRiskRevision };
    }
    if (page.rows.length < ACTIVATION_PAGE) return { inEffectRevision, atRiskRevision };
    below = page.rows[page.rows.length - 1]!.revision_no;
  }
}

export interface StoredPricingFinding extends FindingDateFields<Date> {
  readonly id: string;
  readonly storeId: string;
  readonly saleId: string;
  readonly saleLineId: string;
  readonly deviceId: string | null;
  readonly productId: string | null;
  readonly sellUnit: string;
  readonly kind: PricingSaleFindingKind;
  readonly pricingRevision: number | null;
  readonly criticalRevision: number | null;
  readonly incidentUntrustedEpisode: number | null;
  readonly soldUnitPrice: string;
  readonly expectedUnitPrice: string | null;
  readonly expectedStatus: string | null;
  readonly detectedAtKey: string;
}

export interface FindingDateFields<T> {
  readonly pricedAt: T;
  readonly pricedAtUpper: T;
  readonly saleReceivedAt: T;
  readonly detectedAt: T;
}

export interface ListFindingsDbInput {
  readonly tenantId: string;
  readonly storeId: string;
  readonly kind?: PricingSaleFindingKind | undefined;
  readonly deviceId?: string | undefined;
  readonly limit: number;
  readonly after?: { readonly detectedAtKey: string; readonly id: string } | undefined;
}

interface FindingRow {
  id: string;
  store_id: string;
  sale_id: string;
  sale_line_id: string;
  device_id: string | null;
  product_id: string | null;
  sell_unit: string;
  kind: PricingSaleFindingKind;
  pricing_revision: string | null;
  critical_revision: string | null;
  incident_untrusted_episode: string | null;
  sold_unit_price: string;
  expected_unit_price: string | null;
  expected_status: string | null;
  priced_at: Date;
  priced_at_upper: Date;
  sale_received_at: Date;
  detected_at: Date;
  detected_at_key: string;
}

/** One keyset-ordered page of sale price revalidation findings for a Store (newest first). */
export async function listStorePricingFindings(
  client: PoolClient,
  input: ListFindingsDbInput,
): Promise<{ readonly rows: StoredPricingFinding[]; readonly hasMore: boolean }> {
  const r = await client.query<FindingRow>(
    `SELECT id::text AS id, store_id::text AS store_id, sale_id::text AS sale_id,
            sale_line_id::text AS sale_line_id, device_id::text AS device_id,
            product_id::text AS product_id, sell_unit, kind,
            pricing_revision::text AS pricing_revision,
            critical_revision::text AS critical_revision,
            incident_untrusted_episode::text AS incident_untrusted_episode,
            sold_unit_price::text AS sold_unit_price,
            expected_unit_price::text AS expected_unit_price,
            expected_status, priced_at, priced_at_upper, sale_received_at, detected_at,
            to_char(detected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS detected_at_key
       FROM pricing_sale_line_findings
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid
        AND ($3::text IS NULL OR kind = $3::text)
        AND ($4::uuid IS NULL OR device_id = $4::uuid)
        AND ($5::timestamptz IS NULL OR (detected_at, id) < ($5::timestamptz, $6::uuid))
      ORDER BY detected_at DESC, id DESC
      LIMIT $7`,
    [
      input.tenantId,
      input.storeId,
      input.kind ?? null,
      input.deviceId ?? null,
      input.after?.detectedAtKey ?? null,
      input.after?.id ?? null,
      input.limit + 1,
    ],
  );
  const hasMore = r.rows.length > input.limit;
  const page = r.rows.slice(0, input.limit);
  return {
    hasMore,
    rows: page.map((row) => ({
      id: row.id,
      storeId: row.store_id,
      saleId: row.sale_id,
      saleLineId: row.sale_line_id,
      deviceId: row.device_id,
      productId: row.product_id,
      sellUnit: row.sell_unit,
      kind: row.kind,
      pricingRevision: asNumber(row.pricing_revision),
      criticalRevision: asNumber(row.critical_revision),
      incidentUntrustedEpisode: asNumber(row.incident_untrusted_episode),
      soldUnitPrice: row.sold_unit_price,
      expectedUnitPrice: row.expected_unit_price,
      expectedStatus: row.expected_status,
      pricedAt: row.priced_at,
      pricedAtUpper: row.priced_at_upper,
      saleReceivedAt: row.sale_received_at,
      detectedAt: row.detected_at,
      detectedAtKey: row.detected_at_key,
    })),
  };
}

export interface RecordedDevice extends DeviceFacts {
  readonly appliedAt: Date | null;
  readonly failureCode: string | null;
}

interface Row {
  device_id: string;
  received: string | null;
  applied: string | null;
  applied_at: Date | null;
  failed: string | null;
  failure_code: string | null;
  clock_state: string | null;
  last_check_at: Date | null;
  rolled_back: boolean;
}

/** What is recorded about each till of `deviceIds`. A till can report a clock incident before it has any state. */
export async function recordedDevices(
  client: PoolClient,
  tenantId: string,
  deviceIds: readonly string[],
): Promise<Map<string, RecordedDevice>> {
  if (deviceIds.length === 0) return new Map();
  const r = await client.query<Row>(
    `SELECT d.id::text AS device_id, s.last_received_revision::text AS received,
            s.last_applied_revision::text AS applied, s.last_applied_ack_at AS applied_at,
            s.last_failed_revision::text AS failed, s.last_failure_code AS failure_code,
            s.last_clock_state AS clock_state, s.last_check_at,
            EXISTS (SELECT 1 FROM pricing_device_clock_incidents i
                     WHERE i.tenant_id = $1::uuid AND i.device_id = d.id AND i.kind = 'rolled_back'
                       AND i.reported_at > now() - make_interval(days => $3)) AS rolled_back
       FROM unnest($2::uuid[]) AS d(id)
       LEFT JOIN pricing_device_revision_state s ON s.tenant_id = $1::uuid AND s.device_id = d.id`,
    [tenantId, deviceIds, ROLLED_BACK_SHOWN_DAYS],
  );
  return new Map(
    r.rows.map((row) => [
      row.device_id,
      {
        receivedRevision: asNumber(row.received),
        appliedRevision: asNumber(row.applied),
        appliedAt: row.applied_at,
        failedRevision: asNumber(row.failed),
        failureCode: row.failure_code,
        clockState: row.clock_state,
        lastCheckAt: row.last_check_at,
        rolledBackRecently: row.rolled_back,
      },
    ]),
  );
}

function asNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}
