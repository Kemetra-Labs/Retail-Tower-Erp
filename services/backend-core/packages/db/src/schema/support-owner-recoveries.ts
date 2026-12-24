/**
 * `support_owner_recoveries` — platform staff giving a tenant a new owner after the old one lost
 * access (RTV-58). The CHECKs, the guard triggers and the RLS policies live in
 * `drizzle/0182_support_owner_recoveries.sql`.
 *
 *   - A platform context starts, completes, accepts and ends it; the tenant's own context may only
 *     cancel. One is open per tenant. A closed row is frozen; rows are never deleted.
 *   - The proof is what staff saw, by kind; no copy or number is kept.
 *   - `new_owner_email` is cleared when the recovery closes.
 */
import { boolean, customType, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { invitations } from "./invitations";
import { tenants } from "./tenants";
import { users } from "./users";

export type SupportRecoveryDocument = "commercial_register" | "tax_card" | "national_id" | "lease" | "other_official";
export type SupportRecoveryEndReason =
  | "cancelled_by_shop"
  | "cancelled_by_staff"
  | "owner_signed_in"
  | "members_changed"
  | "tenant_suspended"
  | "lapsed";

const citext = customType<{ data: string }>({ dataType: () => "citext" });

export const supportOwnerRecoveries = pgTable("support_owner_recoveries", {
  id: uuid("id").primaryKey().notNull(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "restrict" }),
  lostOwnerUserId: uuid("lost_owner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  newOwnerEmail: citext("new_owner_email"),
  reason: text("reason").notNull(),
  ticketRef: text("ticket_ref"),
  proofNumberOnFile: boolean("proof_number_on_file").notNull(),
  proofCalledBack: boolean("proof_called_back").notNull(),
  proofDocuments: text("proof_documents").array().$type<SupportRecoveryDocument[]>().notNull(),
  toldOwnerIds: uuid("told_owner_ids").array().notNull(),
  waitHours: integer("wait_hours").notNull(),
  startedByUserId: uuid("started_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedByUserId: uuid("completed_by_user_id").references(() => users.id, { onDelete: "restrict" }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  invitationId: uuid("invitation_id").references(() => invitations.id, { onDelete: "restrict" }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  endedByUserId: uuid("ended_by_user_id").references(() => users.id, { onDelete: "restrict" }),
  endReason: text("end_reason").$type<SupportRecoveryEndReason>(),
});
