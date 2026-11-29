/**
 * `cashier_authorization_losses`: the instant a cashier lost their role or their access to a store at a store where
 * they held no live admission (Jira RT-1621, Planning RT-1620 option 4; `0143_cashier_authorization_losses.sql`,
 * [GATED]).
 *
 * The quarantine repair reads each row as a boundary, like an admission ended `authorization_revoked`: a claimed time
 * after it, with no later admission, is not attributed. Written only by `endAdmissionsForUser`; never updated or
 * deleted. RLS is forced by tenant; the composite FK keeps the store in the row's own tenant.
 */
import { foreignKey, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { stores } from "./stores";
import { tenants } from "./tenants";
import { users } from "./users";

export type CashierAuthorizationLossCause = "role_ineligible" | "store_not_accessible";

export const cashierAuthorizationLosses = pgTable(
  "cashier_authorization_losses",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    storeId: uuid("store_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    lostAt: timestamp("lost_at", { withTimezone: true }).notNull(),
    cause: text("cause").$type<CashierAuthorizationLossCause>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "cashier_authorization_losses_pkey", columns: [t.tenantId, t.storeId, t.userId, t.lostAt] }),
    foreignKey({
      name: "fk_cashier_authorization_losses_store_tenant",
      columns: [t.tenantId, t.storeId],
      foreignColumns: [stores.tenantId, stores.id],
    }).onDelete("restrict"),
  ],
);

export type CashierAuthorizationLossRow = typeof cashierAuthorizationLosses.$inferSelect;
