/**
 * `support_access_grants` — a staff member's request for access to one tenant and
 * what the tenant's owner decided (RTV-58). The CHECKs, the guard triggers and the
 * RLS policies live in `drizzle/0170_support_access_grants.sql` and
 * `drizzle/0171_support_access_repairs.sql`.
 *
 *   - `requested`: undecided and `request_expires_at` is ahead; `lapsed` once it passed.
 *   - `active`: `starts_at` set and `expires_at` is ahead; `expired` once it passed.
 *   - `ended`: `ended_at` / `end_reason` set; the row is then frozen.
 *   - A `repair` grant names its group and the `view` grant it depends on, and never outlives it.
 *   `lapsed` and `expired` are computed, never stored. The database sets every time.
 */
import { pgTable, text, timestamp, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";
import { users } from "./users";

export type SupportAccessKind = "view" | "repair";
export type SupportRepairGroup = "tills" | "sync" | "connection";
export type SupportAccessEndReason =
  | "declined"
  | "withdrawn"
  | "stopped_by_owner"
  | "ended_by_staff"
  | "tenant_suspended";

export const supportAccessGrants = pgTable("support_access_grants", {
  id: uuid("id").primaryKey().notNull(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "restrict" }),
  staffUserId: uuid("staff_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  kind: text("kind").$type<SupportAccessKind>().notNull(),
  reason: text("reason").notNull(),
  ticketRef: text("ticket_ref"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  requestExpiresAt: timestamp("request_expires_at", { withTimezone: true }).notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decidedByUserId: uuid("decided_by_user_id").references(() => users.id, { onDelete: "restrict" }),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  endReason: text("end_reason").$type<SupportAccessEndReason>(),
  repairGroup: text("repair_group").$type<SupportRepairGroup>(),
  parentGrantId: uuid("parent_grant_id").references((): AnyPgColumn => supportAccessGrants.id, { onDelete: "restrict" }),
});

export type SupportAccessGrantRow = typeof supportAccessGrants.$inferSelect;
