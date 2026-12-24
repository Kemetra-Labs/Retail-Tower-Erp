/**
 * `support_access_notices` — one row per person to tell about a support request, an
 * emergency entry, a tenant suspension or an owner recovery (RTV-58). The CHECKs, the guard triggers and
 * the RLS policies live in `drizzle/0172_support_access_emergency.sql` and 0182.
 *
 *   - A platform context inserts it `pending`; the tenant's own context records the
 *     attempts, `sent` or `skipped`, and `seen_at`. Rows are never deleted.
 *   - `subject_id` is the grant's id, or the suspension's own id (then `grant_id` is null),
 *     or the recovery's id (then `recovery_id` too).
 *   - It never holds an email address: that is read when the notice is sent.
 */
import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { supportAccessGrants } from "./support-access-grants";
import { supportOwnerRecoveries } from "./support-owner-recoveries";
import { tenants } from "./tenants";
import { users } from "./users";

export type SupportNoticeSubject =
  | "request"
  | "emergency"
  | "suspension"
  | "recovery_started"
  | "recovery_completed"
  | "recovery_accepted";
/** `fallback`: someone who can't open the support page, told because no owner or admin can be reached. */
export type SupportNoticeRecipientKind = "member" | "fallback";
/** `skipped`: the request was answered first, the recovery moved on, or the recipient's account was deleted. */
export type SupportNoticeState = "pending" | "sent" | "skipped";

export const supportAccessNotices = pgTable("support_access_notices", {
  id: uuid("id").primaryKey().notNull(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "restrict" }),
  subjectType: text("subject_type").$type<SupportNoticeSubject>().notNull(),
  subjectId: uuid("subject_id").notNull(),
  grantId: uuid("grant_id").references(() => supportAccessGrants.id, { onDelete: "restrict" }),
  recoveryId: uuid("recovery_id").references(() => supportOwnerRecoveries.id, { onDelete: "restrict" }),
  recipientUserId: uuid("recipient_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  recipientKind: text("recipient_kind").$type<SupportNoticeRecipientKind>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  state: text("state").$type<SupportNoticeState>().notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  /** Set once; retries move only `lastAttemptAt`. */
  firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  seenAt: timestamp("seen_at", { withTimezone: true }),
});

export type SupportAccessNoticeRow = typeof supportAccessNotices.$inferSelect;
