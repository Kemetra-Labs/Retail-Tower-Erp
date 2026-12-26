/**
 * What the till recorded about how it priced a sale (0198, RTV-20 B5; spec 043
 * §9.1; contract `pos-sales/sales.yaml` 1.33.0-draft `pricingCapture` and
 * `pricingContext`). Stored verbatim for price revalidation; never part of the
 * sale's payload hash. APPEND-ONLY for every role (triggers and CHECKs live in
 * 0198's SQL, which is authoritative). RLS: ENABLE + FORCE, tenant SELECT and
 * INSERT. §XIV: BUSINESS-CLASS.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, foreignKey, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { saleLines } from "./sale-lines";
import { sales } from "./sales";

/** The keys both tables carry from their sale. */
const saleKey = () => ({
  tenantId: uuid("tenant_id").notNull(),
  storeId: uuid("store_id").notNull(),
  saleId: uuid("sale_id").notNull(),
});

export const saleLinePricingCapture = pgTable(
  "sale_line_pricing_capture",
  {
    ...saleKey(),
    saleLineId: uuid("sale_line_id").primaryKey().notNull(),
    pricedAt: timestamp("priced_at", { withTimezone: true }).notNull(),
    pricedAtUpper: timestamp("priced_at_upper", { withTimezone: true }).notNull(),
    timeBasisEpoch: bigint("time_basis_epoch", { mode: "number" }).notNull(),
    stale: boolean("stale").notNull(),
    clockState: text("clock_state").notNull(),
    untrustedEpisode: bigint("untrusted_episode", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({
      name: "fk_sale_line_pricing_capture_line",
      columns: [t.saleLineId, t.saleId, t.tenantId, t.storeId],
      foreignColumns: [saleLines.id, saleLines.saleId, saleLines.tenantId, saleLines.storeId],
    }).onDelete("restrict"),
    index("idx_sale_line_pricing_capture_tenant_sale").on(t.tenantId, t.saleId),
    index("idx_sale_line_pricing_capture_untrusted_episode")
      .on(t.tenantId, t.storeId, t.untrustedEpisode)
      .where(sql`${t.untrustedEpisode} IS NOT NULL`),
  ],
);

export const salePricingContext = pgTable(
  "sale_pricing_context",
  {
    ...saleKey(),
    saleId: uuid("sale_id").primaryKey().notNull(),
    appliedRevision: bigint("applied_revision", { mode: "number" }),
    stale: boolean("stale").notNull(),
    clockState: text("clock_state").notNull(),
    offlineMode: text("offline_mode").notNull(),
    lastPricingCheckAt: timestamp("last_pricing_check_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({
      name: "fk_sale_pricing_context_sale",
      columns: [t.saleId, t.tenantId, t.storeId],
      foreignColumns: [sales.id, sales.tenantId, sales.storeId],
    }).onDelete("restrict"),
    index("idx_sale_pricing_context_tenant").on(t.tenantId, t.saleId),
  ],
);
