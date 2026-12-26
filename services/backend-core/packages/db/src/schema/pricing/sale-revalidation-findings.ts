/**
 * Asynchronous sale price revalidation findings (0201, RTV-20 B5; spec 043
 * §9.3, §10.1, §12.1; contract `pricing/pricing-health.yaml` 1.1.0-draft).
 *
 * Append-only for every role (triggers and CHECKs live in 0201's SQL, which is
 * authoritative). Deduplicated via unique index `uq_pricing_sale_line_findings_dedup`
 * on `(tenant_id, sale_line_id, kind, COALESCE(critical_revision, 0))`.
 * RLS: ENABLE + FORCE, tenant SELECT and INSERT. §XIV: BUSINESS-CLASS.
 */
import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { devices } from "../devices";
import { saleLines } from "../sales/sale-lines";
import { tenantIdColumn } from "./columns";

export const PRICING_SALE_FINDING_KINDS = [
  "price_mismatch",
  "sold_before_correction",
  "possible_sold_before_correction",
  "early_activation",
  "possible_early_activation",
  "device_clock_ahead",
] as const;

export type PricingSaleFindingKind = (typeof PRICING_SALE_FINDING_KINDS)[number];

export const pricingSaleLineFindings = pgTable(
  "pricing_sale_line_findings",
  {
    id: uuid("id").primaryKey().defaultRandom().notNull(),
    tenantId: tenantIdColumn(),
    storeId: uuid("store_id").notNull(),
    saleId: uuid("sale_id").notNull(),
    saleLineId: uuid("sale_line_id").notNull(),
    deviceId: uuid("device_id"),
    productId: uuid("product_id"),
    sellUnit: text("sell_unit").notNull(),
    kind: text("kind").notNull(),
    pricingRevision: bigint("pricing_revision", { mode: "number" }),
    criticalRevision: bigint("critical_revision", { mode: "number" }),
    incidentUntrustedEpisode: bigint("incident_untrusted_episode", { mode: "number" }),
    soldUnitPrice: numeric("sold_unit_price", { precision: 19, scale: 4 }).notNull(),
    expectedUnitPrice: numeric("expected_unit_price", { precision: 19, scale: 4 }),
    expectedStatus: text("expected_status"),
    pricedAt: timestamp("priced_at", { withTimezone: true }).notNull(),
    pricedAtUpper: timestamp("priced_at_upper", { withTimezone: true }).notNull(),
    saleReceivedAt: timestamp("sale_received_at", { withTimezone: true }).notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      "pricing_sale_line_findings_kind",
      sql`${t.kind} IN ('price_mismatch', 'sold_before_correction', 'possible_sold_before_correction', 'early_activation', 'possible_early_activation', 'device_clock_ahead')`,
    ),
    check("pricing_sale_line_findings_pricing_revision", sql`${t.pricingRevision} IS NULL OR ${t.pricingRevision} >= 1`),
    check("pricing_sale_line_findings_critical_revision", sql`${t.criticalRevision} IS NULL OR ${t.criticalRevision} >= 1`),
    check("pricing_sale_line_findings_episode", sql`${t.incidentUntrustedEpisode} IS NULL OR ${t.incidentUntrustedEpisode} >= 1`),
    check("pricing_sale_line_findings_sold_unit_price", sql`${t.soldUnitPrice} >= 0`),
    check(
      "pricing_sale_line_findings_expected_unit_price",
      sql`${t.expectedUnitPrice} IS NULL OR ${t.expectedUnitPrice} >= 0`,
    ),
    check(
      "pricing_sale_line_findings_critical_iff",
      sql`(${t.kind} IN ('sold_before_correction', 'possible_sold_before_correction')) = (${t.criticalRevision} IS NOT NULL)`,
    ),
    foreignKey({
      columns: [t.saleLineId, t.saleId, t.tenantId, t.storeId],
      foreignColumns: [saleLines.id, saleLines.saleId, saleLines.tenantId, saleLines.storeId],
      name: "fk_pricing_sale_line_findings_line",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.deviceId, t.tenantId, t.storeId],
      foreignColumns: [devices.id, devices.tenantId, devices.storeId],
      name: "fk_pricing_sale_line_findings_device",
    }).onDelete("restrict"),
    index("idx_pricing_sale_line_findings_store_detected").on(t.tenantId, t.storeId, t.detectedAt.desc(), t.id.desc()),
    index("idx_pricing_sale_line_findings_sale").on(t.tenantId, t.saleId),
  ],
);
