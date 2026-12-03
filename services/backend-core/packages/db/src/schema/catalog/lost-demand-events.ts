/**
 * `lost_demand_events` — the W1 lost-demand record (Jira RT-1695, decision record RT-1646 §3;
 * `0151_lost_demand_events.sql`, [GATED]).
 *
 * One row per explicit cashier action "customer asked, not available", append-only (no UPDATE or DELETE policy).
 * Exactly one subject: a tenant product, a barcode or a screened description of at most 60 characters. Tenant, store,
 * terminal and operator come from the POS principal; the terminal and operator are audit-only. Durable dedup on
 * (tenant, store, client_event_id). RLS is forced by tenant and by the 0011 store sentinel.
 */
import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { devices } from "../devices";
import { stores } from "../stores";
import { tenants } from "../tenants";
import { users } from "../users";
import { tenantProducts } from "./tenant-products";

export const lostDemandEvents = pgTable(
  "lost_demand_events",
  {
    id: uuid("id").primaryKey().notNull(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "restrict" })
      .notNull(),
    storeId: uuid("store_id").notNull(),
    clientEventId: uuid("client_event_id").notNull(),
    terminalId: uuid("terminal_id")
      .references(() => devices.id, { onDelete: "restrict" })
      .notNull(),
    operatorId: uuid("operator_id")
      .references(() => users.id, { onDelete: "restrict" })
      .notNull(),
    reason: text("reason").$type<"out_of_stock" | "not_carried">().notNull(),
    itemKind: text("item_kind").$type<"product" | "barcode" | "text">().notNull(),
    productId: uuid("product_id").references(() => tenantProducts.id, { onDelete: "restrict" }),
    barcode: text("barcode"),
    description: text("description"),
    quantityRequested: integer("quantity_requested").notNull().default(1),
    businessDay: date("business_day").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").$type<"cashier_manual">().notNull().default("cashier_manual"),
  },
  (t) => [
    foreignKey({
      name: "fk_lost_demand_events_store_tenant",
      columns: [t.tenantId, t.storeId],
      foreignColumns: [stores.tenantId, stores.id],
    }).onDelete("restrict"),
    unique("lost_demand_events_client_event_uk").on(t.tenantId, t.storeId, t.clientEventId),
    check("lost_demand_events_reason_valid", sql`${t.reason} IN ('out_of_stock', 'not_carried')`),
    check("lost_demand_events_item_kind_valid", sql`${t.itemKind} IN ('product', 'barcode', 'text')`),
    check(
      "lost_demand_events_one_subject",
      sql`(${t.itemKind} = 'product' AND ${t.productId} IS NOT NULL AND ${t.barcode} IS NULL AND ${t.description} IS NULL) OR (${t.itemKind} = 'barcode' AND ${t.productId} IS NULL AND ${t.barcode} IS NOT NULL AND ${t.description} IS NULL) OR (${t.itemKind} = 'text' AND ${t.productId} IS NULL AND ${t.barcode} IS NULL AND ${t.description} IS NOT NULL)`,
    ),
    check("lost_demand_events_barcode_length", sql`${t.barcode} IS NULL OR length(${t.barcode}) BETWEEN 1 AND 200`),
    check(
      "lost_demand_events_description_length",
      sql`${t.description} IS NULL OR length(${t.description}) BETWEEN 2 AND 60`,
    ),
    check("lost_demand_events_quantity_range", sql`${t.quantityRequested} BETWEEN 1 AND 99`),
    check("lost_demand_events_source_valid", sql`${t.source} IN ('cashier_manual')`),
    index("idx_lost_demand_events_store_day").on(t.tenantId, t.storeId, t.businessDay),
    index("idx_lost_demand_events_tenant_day").on(t.tenantId, t.businessDay),
  ],
);
