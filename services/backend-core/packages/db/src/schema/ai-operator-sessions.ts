/**
 * `ai_operator_sessions` — the cashier AI operator session (Jira RT-1699, RT-1645 slice b, Confluence 104988673 §5
 * option B; `drizzle/0152_ai_operator_sessions.sql`, [GATED]). Wire contract: `pos-cashier-ai-sessions.openapi.yaml`.
 *
 *   - One row per mint, bound to one live cashier admission on one device. LIVE while `ended_at IS NULL` and
 *     `expires_at > now()`; never renewed. At most one live row per (tenant, admission)
 *     (`uq_ai_operator_sessions_live_admission`): a new mint ends the earlier one as `superseded`.
 *   - Only the SHA-256 of the opaque token is stored. The lifetime is at most 900 s.
 *   - Tenant-RLS-forced; SELECT, INSERT and UPDATE policies, no DELETE policy.
 */
import { sql } from "drizzle-orm";
import { check, customType, foreignKey, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { cashierAdmissions } from "./cashier-admissions";
import { devices } from "./devices";
import { stores } from "./stores";
import { tenants } from "./tenants";
import { users } from "./users";

/** sha256(ai_session_token): 32 bytes, never the raw token. */
const sha256Digest = customType<{ data: Buffer; default: false }>({ dataType: () => "bytea" });

/** The closed server-side end reasons (RT-1645 §3.4); never returned on the wire. */
export const AI_OPERATOR_SESSION_END_REASONS = [
  "expired",
  "client_end",
  "superseded",
  "admission_ended",
  "authorization_revoked",
  "cashier_ineligible",
  "cashier_suspended",
  "device_revoked",
] as const;
export type AiOperatorSessionEndReason = (typeof AI_OPERATOR_SESSION_END_REASONS)[number];

export const aiOperatorSessions = pgTable(
  "ai_operator_sessions",
  {
    id: uuid("id").primaryKey().notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    // Same-tenant composite FKs (admission, store), declared below.
    admissionId: uuid("admission_id").notNull(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    storeId: uuid("store_id").notNull(),
    tokenHash: sha256Digest("token_hash").notNull(),
    audience: text("audience").$type<"rt.pos.cashier_ai">().notNull().default("rt.pos.cashier_ai"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason").$type<AiOperatorSessionEndReason>(),
    // 0160 (RT-1700): sha256(idempotency_key) of the mint that created the row; never the raw key.
    mintKeyHash: sha256Digest("mint_key_hash"),
  },
  (t) => [
    unique("uq_ai_operator_sessions_token_hash").on(t.tokenHash),
    foreignKey({
      name: "fk_ai_operator_sessions_store_tenant",
      columns: [t.tenantId, t.storeId],
      foreignColumns: [stores.tenantId, stores.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "fk_ai_operator_sessions_admission_tenant",
      columns: [t.tenantId, t.admissionId],
      foreignColumns: [cashierAdmissions.tenantId, cashierAdmissions.id],
    }).onDelete("restrict"),
    check("ai_operator_sessions_token_hash_len", sql`octet_length(${t.tokenHash}) = 32`),
    check("ai_operator_sessions_audience_valid", sql`${t.audience} = 'rt.pos.cashier_ai'`),
    check(
      "ai_operator_sessions_window_valid",
      sql`${t.expiresAt} > ${t.createdAt} AND ${t.expiresAt} <= ${t.createdAt} + interval '900 seconds'`,
    ),
    check(
      "ai_operator_sessions_end_reason_valid",
      sql`${t.endReason} IS NULL OR ${t.endReason} IN (${sql.raw(AI_OPERATOR_SESSION_END_REASONS.map((r) => `'${r}'`).join(", "))})`,
    ),
    check("ai_operator_sessions_ended_has_reason", sql`(${t.endedAt} IS NULL) = (${t.endReason} IS NULL)`),
    check(
      "ai_operator_sessions_mint_key_hash_len",
      sql`${t.mintKeyHash} IS NULL OR octet_length(${t.mintKeyHash}) = 32`,
    ),
    check("ai_operator_sessions_ended_after_created", sql`${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.createdAt}`),
    uniqueIndex("uq_ai_operator_sessions_live_admission")
      .on(t.tenantId, t.admissionId)
      .where(sql`${t.endedAt} IS NULL`),
    index("idx_ai_operator_sessions_device_live")
      .on(t.tenantId, t.deviceId)
      .where(sql`${t.endedAt} IS NULL`),
    index("idx_ai_operator_sessions_mint_key")
      .on(t.tenantId, t.deviceId, t.mintKeyHash)
      .where(sql`${t.mintKeyHash} IS NOT NULL`),
  ],
);
