/**
 * RT-1694 slice 2 (`0156_tenant_vat_setting.sql`, `[GATED: migration]`): the tenant "VAT registered" switch.
 * Contract: `tenant-vat-setting.openapi.yaml` 1.0.0-draft (owner decision RT-1685).
 *
 * `tenant_vat_setting_revisions` is append-only (FORCE RLS; tenant SELECT and INSERT, platform-admin SELECT; no UPDATE
 * or DELETE policy). The tenant's value is its latest revision by (`created_at`, `id`), or `false` when it has none
 * (`TENANT_VAT_REGISTERED_DEFAULT`, a constant, not a row). `reason` is short free text documented "no PII".
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { tenants } from "./tenants";

/** RT-1685: the switch is off until the owner turns it on. */
export const TENANT_VAT_REGISTERED_DEFAULT = false;

export const tenantVatSettingRevisions = pgTable(
  "tenant_vat_setting_revisions",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    vatRegistered: boolean("vat_registered").notNull(),
    reason: text("reason").notNull(),
    createdByUserId: uuid("created_by_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_tenant_vat_setting_revisions_id_tenant").on(t.id, t.tenantId),
    index("idx_tenant_vat_setting_revisions_tenant_latest").on(t.tenantId, t.createdAt.desc(), t.id.desc()),
    check("tenant_vat_setting_revisions_reason_bounds", sql`length(${t.reason}) BETWEEN 1 AND 200`),
  ],
);
