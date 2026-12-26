/**
 * RTV-20 B5 — DB runner for PR-12 asynchronous sale price revalidation (spec 043 §9.3).
 *
 * Lives in `@data-pulse-2/db` so `apps/worker` (`SaleProcessingProcessor` and
 * `PricingClockIncidentConsumer`) executes the exact same engine inside its own
 * tenant-scoped transaction (`app.current_tenant` set) with an explicit
 * `tenant_id` predicate on every statement.
 *
 * Append-only and idempotent: inserts into `pricing_sale_line_findings` with
 * `ON CONFLICT (tenant_id, sale_line_id, kind, COALESCE(critical_revision, 0)) DO NOTHING`.
 */
import type { PoolClient } from "pg";

import type { PricingSaleFindingKind } from "../../schema/pricing/sale-revalidation-findings";
import {
  evaluateSaleLinePricing,
  type ClockState,
  type CriticalKeyChange,
  type EpisodeIncidents,
} from "./sale-revalidation";
import {
  loadPricingBook,
  loadPricingEvents,
  loadPricingMemberships,
  pricingLocalTextSql,
  pricingWallClock,
} from "./pricing-data-loader";
import { resolvePrice } from "./resolve";
import { localWallClockToInstant } from "./store-local-time";
import type {
  ResolutionData,
  ResolutionStore,
  ResolutionZoneMembership,
} from "./types";

interface SaleLineToRevalidateRow {
  sale_line_id: string;
  sale_id: string;
  device_id: string | null;
  product_id: string;
  sell_unit: string;
  unit_price: string;
  currency_code: string;
  sale_received_at: Date;
  source_scope: string;
  price_event_id: string;
  price_kind: string;
  pricing_revision: string;
  priced_at: Date;
  priced_at_upper: Date;
  time_basis_epoch: string;
  stale: boolean;
  clock_state: ClockState;
  untrusted_episode: string | null;
}

interface IncidentRow {
  kind: "ran_ahead" | "rolled_back";
  untrusted_episode: string;
  trusted_floor: Date;
  anchored_at: Date;
}

interface CriticalLineRow {
  revision_no: string;
  product_id: string;
  sell_unit: string;
  scope: "book" | "zone" | "store";
  price_zone_id: string | null;
  zone_is_default: boolean;
  time_basis: "store_local" | "absolute";
  effective_from_local: string | null;
  effective_from: Date;
}

interface CriticalMembershipRow {
  revision_no: string;
  effective_from: Date;
}

interface FindingInsertRow {
  tenantId: string;
  storeId: string;
  saleId: string;
  saleLineId: string;
  deviceId: string | null;
  productId: string;
  sellUnit: string;
  kind: PricingSaleFindingKind;
  pricingRevision: number;
  criticalRevision: number | null;
  incidentUntrustedEpisode: number | null;
  soldUnitPrice: string;
  expectedUnitPrice: string | null;
  expectedStatus: string | null;
  pricedAt: Date;
  pricedAtUpper: Date;
  saleReceivedAt: Date;
}

async function loadPricingSaleLines(
  client: PoolClient,
  tenantId: string,
  storeId: string,
  saleId: string,
): Promise<SaleLineToRevalidateRow[]> {
  const r = await client.query<SaleLineToRevalidateRow>(
    `SELECT sl.id::text AS sale_line_id, sl.sale_id::text AS sale_id, s.device_id::text AS device_id,
            sl.tenant_product_ref::text AS product_id, sl.unit AS sell_unit, sl.unit_price::text AS unit_price,
            sl.currency_code, s.received_at AS sale_received_at,
            p.source_scope, p.price_event_id::text AS price_event_id, p.price_kind,
            p.pricing_revision::text AS pricing_revision,
            c.priced_at, c.priced_at_upper, c.time_basis_epoch::text AS time_basis_epoch,
            c.stale, c.clock_state, c.untrusted_episode::text AS untrusted_episode
       FROM sale_lines sl
       JOIN sales s
         ON s.id = sl.sale_id AND s.tenant_id = sl.tenant_id AND s.store_id = sl.store_id
       JOIN sale_line_pricing_provenance p
         ON p.sale_line_id = sl.id AND p.sale_id = sl.sale_id
        AND p.tenant_id = sl.tenant_id AND p.store_id = sl.store_id
        AND p.origin = 'pricing'
       JOIN sale_line_pricing_capture c
         ON c.sale_line_id = sl.id AND c.sale_id = sl.sale_id
        AND c.tenant_id = sl.tenant_id AND c.store_id = sl.store_id
      WHERE sl.tenant_id = $1::uuid AND sl.store_id = $2::uuid AND sl.sale_id = $3::uuid
        AND sl.tenant_product_ref IS NOT NULL`,
    [tenantId, storeId, saleId],
  );
  return r.rows;
}

async function loadStoreTimezone(client: PoolClient, tenantId: string, storeId: string): Promise<string | null> {
  const r = await client.query<{ timezone: string }>(
    `SELECT timezone FROM stores WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [tenantId, storeId],
  );
  return r.rows[0]?.timezone ?? null;
}

async function loadIncidentsByEpisode(
  client: PoolClient,
  tenantId: string,
  deviceId: string | null,
  episodes: readonly number[],
): Promise<Map<number, EpisodeIncidents>> {
  const out = new Map<number, EpisodeIncidents>();
  if (deviceId === null || episodes.length === 0) return out;
  const r = await client.query<IncidentRow>(
    `SELECT kind, untrusted_episode::text AS untrusted_episode, trusted_floor, anchored_at
       FROM pricing_device_clock_incidents
      WHERE tenant_id = $1::uuid AND device_id = $2::uuid AND untrusted_episode = ANY($3::bigint[])`,
    [tenantId, deviceId, episodes],
  );
  for (const row of r.rows) {
    const ep = Number(row.untrusted_episode);
    const prev = out.get(ep) ?? { ranAhead: null, anyAnchoredAt: null };
    const anyAnchoredAt =
      prev.anyAnchoredAt === null || row.anchored_at.getTime() < prev.anyAnchoredAt.getTime()
        ? row.anchored_at
        : prev.anyAnchoredAt;
    const ranAhead = row.kind === "ran_ahead" ? { trustedFloor: row.trusted_floor, anchoredAt: row.anchored_at } : prev.ranAhead;
    out.set(ep, { ranAhead, anyAnchoredAt });
  }
  return out;
}

/** Exact per-Store activation instant for a critical change-set line (matches `storeActivationMs`). */
function criticalLineActivationMs(
  row: CriticalLineRow,
  timezone: string,
  memberships: readonly ResolutionZoneMembership[],
): number {
  if (row.time_basis === "absolute" || row.effective_from_local === null) return row.effective_from.getTime();
  const wall = pricingWallClock(row.effective_from_local);
  if (wall === null) return row.effective_from.getTime();
  let lineMs: number;
  try {
    lineMs = localWallClockToInstant(wall, timezone).getTime();
  } catch (err) {
    if (err instanceof RangeError) return row.effective_from.getTime();
    throw err;
  }
  if (row.scope !== "zone") return lineMs;
  const revision = Number(row.revision_no);
  const seen = memberships.filter((m) => m.publishedInRevision < revision && (m.endedInRevision === null || m.endedInRevision >= revision));
  const ownSpans = seen
    .filter((m) => m.priceZoneId === row.price_zone_id)
    .map((m) => ({ fromMs: m.effectiveFrom.getTime(), toMs: m.effectiveTo === null ? null : m.effectiveTo.getTime() }));
  const starts = ownSpans.filter((s) => s.toMs === null || s.toMs > lineMs).map((s) => Math.max(lineMs, s.fromMs));
  if (!row.zone_is_default) return starts.length === 0 ? lineMs : Math.min(...starts);
  const allSpans = seen
    .map((m) => ({ fromMs: m.effectiveFrom.getTime(), toMs: m.effectiveTo === null ? null : m.effectiveTo.getTime() }))
    .sort((a, b) => a.fromMs - b.fromMs);
  let gap = lineMs;
  for (const s of allSpans) {
    if (s.fromMs > gap) break;
    gap = Math.max(gap, s.toMs ?? Number.POSITIVE_INFINITY);
  }
  const first = Math.min(gap, ...starts);
  return Number.isFinite(first) ? first : row.effective_from.getTime();
}

async function loadCriticalRevisions(
  client: PoolClient,
  tenantId: string,
  storeId: string,
  timezone: string,
  minPricingRevision: number,
  productIds: readonly string[],
  memberships: readonly ResolutionZoneMembership[],
): Promise<{
  readonly byKey: Map<string, CriticalKeyChange[]>;
  readonly zoneMoves: CriticalMembershipRow[];
}> {
  const r = await client.query<CriticalLineRow>(
    `SELECT r.revision_no::text AS revision_no, p.product_id::text AS product_id, p.sell_unit,
            l.scope, l.price_zone_id::text AS price_zone_id, COALESCE(z.is_default, false) AS zone_is_default,
            l.time_basis, ${pricingLocalTextSql("l.effective_from_local")} AS effective_from_local, p.effective_from
       FROM pricing_revision_stores s
       JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no AND r.critical
       JOIN change_sets c ON c.tenant_id = r.tenant_id AND c.id = r.change_set_id
       JOIN price_change_set_preview_lines p
         ON p.tenant_id = c.tenant_id AND p.change_set_id = c.id AND p.change_set_version = c.version
        AND p.store_id = s.store_id AND p.product_id = ANY($4::uuid[])
       JOIN price_change_set_lines l
         ON l.tenant_id = p.tenant_id AND l.change_set_id = p.change_set_id
        AND l.change_set_version = p.change_set_version AND l.line_no = p.line_no
       LEFT JOIN price_zones z ON z.tenant_id = l.tenant_id AND z.id = l.price_zone_id
      WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.revision_no > $3::bigint
      ORDER BY r.revision_no ASC`,
    [tenantId, storeId, minPricingRevision, productIds],
  );
  const byKey = new Map<string, CriticalKeyChange[]>();
  const earliestPerRevKey = new Map<string, number>();
  for (const row of r.rows) {
    const revisionNo = Number(row.revision_no);
    const activationMs = criticalLineActivationMs(row, timezone, memberships);
    const mapKey = `${row.product_id}|${row.sell_unit}`;
    const revKey = `${revisionNo}|${mapKey}`;
    const existing = earliestPerRevKey.get(revKey);
    if (existing === undefined || activationMs < existing) earliestPerRevKey.set(revKey, activationMs);
  }
  for (const [revKey, activationMs] of earliestPerRevKey) {
    const [revStr, productId, sellUnit] = revKey.split("|");
    const mapKey = `${productId}|${sellUnit}`;
    const list = byKey.get(mapKey) ?? [];
    list.push({ revisionNo: Number(revStr), activationMs });
    byKey.set(mapKey, list);
  }

  const moves = await client.query<CriticalMembershipRow>(
    `SELECT r.revision_no::text AS revision_no, m.effective_from
       FROM pricing_revision_stores s
       JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no AND r.critical
       JOIN change_sets c ON c.tenant_id = r.tenant_id AND c.id = r.change_set_id
       JOIN price_change_set_preview_memberships m
         ON m.tenant_id = c.tenant_id AND m.change_set_id = c.id AND m.change_set_version = c.version
        AND m.store_id = s.store_id
      WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.revision_no > $3::bigint
      ORDER BY r.revision_no ASC`,
    [tenantId, storeId, minPricingRevision],
  );
  return { byKey, zoneMoves: moves.rows };
}

function mergeZoneMoveChanges(
  existing: readonly CriticalKeyChange[],
  zoneMoves: readonly CriticalMembershipRow[],
  productId: string,
  sellUnit: string,
  store: ResolutionStore,
  resolutionData: ResolutionData,
  lineRevision: number,
): CriticalKeyChange[] {
  if (zoneMoves.length === 0) return [...existing];
  const seen = new Set(existing.map((c) => c.revisionNo));
  const merged = [...existing];
  for (const move of zoneMoves) {
    const rev = Number(move.revision_no);
    if (rev <= lineRevision || seen.has(rev)) continue;
    const before = resolvePrice(productId, sellUnit, store, move.effective_from, rev - 1, resolutionData);
    const after = resolvePrice(productId, sellUnit, store, move.effective_from, rev, resolutionData);
    const changed =
      before.status !== after.status ||
      (before.status === "priced" && after.status === "priced" && before.price !== after.price);
    if (changed) {
      merged.push({ revisionNo: rev, activationMs: move.effective_from.getTime() });
      seen.add(rev);
    }
  }
  return merged.sort((a, b) => a.revisionNo - b.revisionNo);
}

async function insertFindings(client: PoolClient, rows: readonly FindingInsertRow[]): Promise<number> {
  if (rows.length === 0) return 0;
  const r = await client.query(
    `INSERT INTO pricing_sale_line_findings
       (tenant_id, store_id, sale_id, sale_line_id, device_id, product_id, sell_unit, kind,
        pricing_revision, critical_revision, incident_untrusted_episode,
        sold_unit_price, expected_unit_price, expected_status,
        priced_at, priced_at_upper, sale_received_at)
     SELECT f.tenant_id, f.store_id, f.sale_id, f.sale_line_id, f.device_id, f.product_id, f.sell_unit, f.kind,
            f.pricing_revision, f.critical_revision, f.incident_untrusted_episode,
            f.sold_unit_price, f.expected_unit_price, f.expected_status,
            f.priced_at, f.priced_at_upper, f.sale_received_at
       FROM unnest(
         $1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::uuid[], $6::uuid[], $7::text[], $8::text[],
         $9::bigint[], $10::bigint[], $11::bigint[],
         $12::numeric[], $13::numeric[], $14::text[],
         $15::timestamptz[], $16::timestamptz[], $17::timestamptz[]
       ) AS f(
         tenant_id, store_id, sale_id, sale_line_id, device_id, product_id, sell_unit, kind,
         pricing_revision, critical_revision, incident_untrusted_episode,
         sold_unit_price, expected_unit_price, expected_status,
         priced_at, priced_at_upper, sale_received_at
       )
     ON CONFLICT (tenant_id, sale_line_id, kind, COALESCE(critical_revision, 0)) DO NOTHING`,
    [
      rows.map((x) => x.tenantId),
      rows.map((x) => x.storeId),
      rows.map((x) => x.saleId),
      rows.map((x) => x.saleLineId),
      rows.map((x) => x.deviceId),
      rows.map((x) => x.productId),
      rows.map((x) => x.sellUnit),
      rows.map((x) => x.kind),
      rows.map((x) => x.pricingRevision),
      rows.map((x) => x.criticalRevision),
      rows.map((x) => x.incidentUntrustedEpisode),
      rows.map((x) => x.soldUnitPrice),
      rows.map((x) => x.expectedUnitPrice),
      rows.map((x) => x.expectedStatus),
      rows.map((x) => x.pricedAt),
      rows.map((x) => x.pricedAtUpper),
      rows.map((x) => x.saleReceivedAt),
    ],
  );
  return r.rowCount ?? 0;
}

/**
 * Revalidate every pricing-captured line of one sale against the Pricing domain resolver,
 * newer critical revisions, and reported clock incidents. Idempotent; returns the number
 * of newly inserted finding rows.
 */
export async function revalidateSalePricing(
  client: PoolClient,
  input: { readonly tenantId: string; readonly storeId: string; readonly saleId: string },
): Promise<number> {
  const lines = await loadPricingSaleLines(client, input.tenantId, input.storeId, input.saleId);
  if (lines.length === 0) return 0;

  const timezone = await loadStoreTimezone(client, input.tenantId, input.storeId);
  if (timezone === null) return 0;

  const store: ResolutionStore = { id: input.storeId, tenantId: input.tenantId, timezone };
  const productIds = [...new Set(lines.map((l) => l.product_id))];
  const lineRevisions = lines.map((l) => Number(l.pricing_revision));
  const minRev = Math.min(...lineRevisions);
  const maxRev = Math.max(...lineRevisions);
  const episodes = [
    ...new Set(lines.flatMap((l) => (l.untrusted_episode === null ? [] : [Number(l.untrusted_episode)]))),
  ];
  const deviceId = lines[0]!.device_id;

  const book = await loadPricingBook(client, input.tenantId);
  const allMemberships =
    book === null
      ? []
      : await loadPricingMemberships(client, {
          tenantId: input.tenantId,
          bookId: book.id,
          storeId: input.storeId,
          revision: Number.MAX_SAFE_INTEGER,
          sinceRevision: 1,
        });
  const { byKey, zoneMoves } = await loadCriticalRevisions(
    client,
    input.tenantId,
    input.storeId,
    timezone,
    minRev,
    productIds,
    allMemberships,
  );
  const maxNeededRev = zoneMoves.reduce((max, m) => Math.max(max, Number(m.revision_no)), maxRev);
  const events =
    book === null
      ? []
      : (
          await loadPricingEvents(client, {
            tenantId: input.tenantId,
            bookId: book.id,
            storeId: input.storeId,
            productIds,
            revision: maxNeededRev,
            sinceRevision: minRev,
          })
        ).events;
  const resolutionData: ResolutionData = { book, memberships: allMemberships, events };
  const incidentsByEpisode = await loadIncidentsByEpisode(client, input.tenantId, deviceId, episodes);

  const toInsert: FindingInsertRow[] = [];
  for (const row of lines) {
    const pricingRevision = Number(row.pricing_revision);
    const untrustedEpisode = row.untrusted_episode === null ? null : Number(row.untrusted_episode);
    const criticalChanges = mergeZoneMoveChanges(
      byKey.get(`${row.product_id}|${row.sell_unit}`) ?? [],
      zoneMoves,
      row.product_id,
      row.sell_unit,
      store,
      resolutionData,
      pricingRevision,
    );
    const episodeIncidents: EpisodeIncidents =
      untrustedEpisode === null
        ? { ranAhead: null, anyAnchoredAt: null }
        : (incidentsByEpisode.get(untrustedEpisode) ?? { ranAhead: null, anyAnchoredAt: null });

    const drafts = evaluateSaleLinePricing({
      line: {
        saleLineId: row.sale_line_id,
        saleId: row.sale_id,
        productId: row.product_id,
        sellUnit: row.sell_unit,
        unitPrice: row.unit_price,
        currencyCode: row.currency_code,
      },
      provenance: {
        sourceScope: row.source_scope,
        priceEventId: row.price_event_id,
        priceKind: row.price_kind,
        pricingRevision,
      },
      capture: {
        pricedAt: row.priced_at,
        pricedAtUpper: row.priced_at_upper,
        timeBasisEpoch: Number(row.time_basis_epoch),
        stale: row.stale,
        clockState: row.clock_state,
        untrustedEpisode,
      },
      saleReceivedAt: row.sale_received_at,
      store,
      resolutionData,
      criticalChanges,
      episodeIncidents,
    });
    for (const draft of drafts) {
      toInsert.push({
        tenantId: input.tenantId,
        storeId: input.storeId,
        saleId: row.sale_id,
        saleLineId: row.sale_line_id,
        deviceId: row.device_id,
        productId: row.product_id,
        sellUnit: row.sell_unit,
        kind: draft.kind,
        pricingRevision,
        criticalRevision: draft.criticalRevision,
        incidentUntrustedEpisode: draft.incidentUntrustedEpisode,
        soldUnitPrice: draft.soldUnitPrice,
        expectedUnitPrice: draft.expectedUnitPrice,
        expectedStatus: draft.expectedStatus,
        pricedAt: row.priced_at,
        pricedAtUpper: row.priced_at_upper,
        saleReceivedAt: row.sale_received_at,
      });
    }
  }
  return insertFindings(client, toInsert);
}

/**
 * Retroactively revalidate sales of `(tenantId, storeId, deviceId)` whose untrusted
 * pricing lines belong to any of the newly reported `ran_ahead` `episodes` (spec 043 §9.3).
 */
export async function revalidateDeviceEpisodesOnIncidents(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly storeId: string;
    readonly deviceId: string;
    readonly episodes: readonly number[];
  },
): Promise<number> {
  if (input.episodes.length === 0) return 0;
  const r = await client.query<{ sale_id: string }>(
    `SELECT DISTINCT c.sale_id::text AS sale_id
       FROM sale_line_pricing_capture c
       JOIN sales s
         ON s.id = c.sale_id AND s.tenant_id = c.tenant_id AND s.store_id = c.store_id
       JOIN sale_line_pricing_provenance p
         ON p.sale_line_id = c.sale_line_id AND p.sale_id = c.sale_id
        AND p.tenant_id = c.tenant_id AND p.store_id = c.store_id
        AND p.origin = 'pricing'
      WHERE c.tenant_id = $1::uuid AND c.store_id = $2::uuid AND s.device_id = $3::uuid
        AND c.clock_state IN ('unverified', 'suspect')
        AND c.untrusted_episode = ANY($4::bigint[])`,
    [input.tenantId, input.storeId, input.deviceId, input.episodes],
  );
  let inserted = 0;
  for (const row of r.rows) {
    inserted += await revalidateSalePricing(client, {
      tenantId: input.tenantId,
      storeId: input.storeId,
      saleId: row.sale_id,
    });
  }
  return inserted;
}
