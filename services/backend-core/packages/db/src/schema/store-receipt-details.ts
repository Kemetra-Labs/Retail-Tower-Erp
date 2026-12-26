/**
 * `store_receipt_detail_revisions` — RTV-166 (`0200_store_receipt_details.sql`, [GATED]). Contract:
 * `store-receipt-details.openapi.yaml`. Immutable revisions of the name, address and tax registration id
 * printed on a store's receipts; the current value is the highest `revision_number`. Checks, the composite
 * store FK and the tenant RLS policies live in the SQL migration.
 */
import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { tenants } from "./tenants";
import { users } from "./users";

export const storeReceiptDetailRevisions = pgTable("store_receipt_detail_revisions", {
  id: uuid("id").primaryKey().notNull(),
  storeId: uuid("store_id").notNull(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "restrict" }),
  branchName: text("branch_name").notNull(),
  branchAddress: text("branch_address").notNull(),
  taxRegistrationId: text("tax_registration_id").notNull(),
  revisionNumber: integer("revision_number").notNull(),
  createdByUserId: uuid("created_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
