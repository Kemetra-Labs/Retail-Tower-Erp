/**
 * `support_owner_invitations` — marks an `invitations` row that platform staff sent to a
 * tenant's first owner, or to the new owner after a recovery (RTV-58). The guard triggers and the RLS policy live in
 * `drizzle/0174_support_owner_invitations.sql` and 0175: a platform context inserts, and rows are
 * never changed or deleted. The address, the token and the state stay on `invitations`.
 */
import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { invitations } from "./invitations";
import { tenants } from "./tenants";
import { users } from "./users";

export const supportOwnerInvitations = pgTable("support_owner_invitations", {
  invitationId: uuid("invitation_id")
    .primaryKey()
    .references(() => invitations.id, { onDelete: "restrict" }),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "restrict" }),
  kind: text("kind").$type<"first_owner" | "lost_owner">().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  createdByUserId: uuid("created_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
});
