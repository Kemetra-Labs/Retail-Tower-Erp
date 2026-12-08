/**
 * Persistence for cashier AI operator sessions (RT-1700, RT-1645 slice d; tables from migrations 0152 and 0160).
 *
 * Every method runs on the caller's tenant-scoped `PoolClient` (inside `runWithTenantContext`), so the 0152 RLS
 * policies apply, and every query also names `tenant_id`. Times are the request's one clock reading (`at`), taken
 * after the locks, exactly as in `CashierAdmissionsRepository`.
 *
 * Only the SHA-256 digest of the session token and of the mint idempotency key is ever written or compared.
 */
import type { PoolClient } from "pg";

import type { DeviceScope } from "./device-scope";
import type { EndReason as AdmissionEndReason } from "./cashier-admissions.repository";

export type AiSessionEndReason =
  | "expired"
  | "client_end"
  | "superseded"
  | "admission_ended"
  | "authorization_revoked"
  | "cashier_ineligible"
  | "cashier_suspended"
  | "device_revoked";

/** One `ai_operator_sessions` row, as the runtime reads it. */
export interface AiSessionRow {
  readonly id: string;
  readonly storeId: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly admissionId: string;
  readonly expiresAt: Date;
  readonly endedAt: Date | null;
  readonly endReason: AiSessionEndReason | null;
}

/** The admission an AI session is bound to, read in the device's tenant. */
export interface AdmissionState {
  readonly storeId: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly expiresAt: Date;
  readonly endedAt: Date | null;
  readonly endReason: AdmissionEndReason | null;
}

export interface NewAiSession {
  readonly id: string;
  readonly scope: DeviceScope;
  readonly userId: string;
  readonly admissionId: string;
  readonly tokenHash: Buffer;
  readonly mintKeyHash: Buffer;
  readonly at: Date;
  readonly expiresAt: Date;
}

/** Which session, when, and why it ends. */
export interface SessionEnd {
  readonly id: string;
  readonly at: Date;
  readonly reason: AiSessionEndReason;
}

export interface SupersededSession {
  readonly id: string;
  readonly reason: "superseded" | "expired";
}

export interface AiSessionStore {
  lockMintKey(client: PoolClient, scope: DeviceScope, keyHash: Buffer): Promise<void>;
  /** The latest session this device minted with this key, in any state. */
  findByMintKey(client: PoolClient, scope: DeviceScope, keyHash: Buffer): Promise<AiSessionRow | null>;
  /** The session holding this token digest in the tenant, in any state and on any device. */
  findByToken(client: PoolClient, tenantId: string, tokenHash: Buffer): Promise<AiSessionRow | null>;
  readAdmission(client: PoolClient, tenantId: string, admissionId: string): Promise<AdmissionState | null>;
  /** End every live session of the admission (`superseded`, or `expired` when already past its TTL). */
  supersede(client: PoolClient, tenantId: string, admissionId: string, at: Date): Promise<SupersededSession[]>;
  insert(client: PoolClient, session: NewAiSession): Promise<void>;
  /** Replace the token digest of a live session (an idempotent replay re-issues the token). */
  reissue(client: PoolClient, tenantId: string, id: string, tokenHash: Buffer): Promise<boolean>;
  /** End a live session; false when it was not live. */
  end(client: PoolClient, tenantId: string, end: SessionEnd): Promise<boolean>;
  /** End this device's live session `id` (`client_end`, or `expired` when past its `expires_at`). */
  endOwned(client: PoolClient, scope: DeviceScope, id: string, at: Date): Promise<AiSessionRow | null>;
}

const SESSION_COLUMNS = `id, store_id, device_id, user_id, admission_id, expires_at, ended_at, end_reason`;

interface SessionDbRow {
  id: string;
  store_id: string;
  device_id: string;
  user_id: string;
  admission_id: string;
  expires_at: Date;
  ended_at: Date | null;
  end_reason: AiSessionEndReason | null;
}

function toSession(row: SessionDbRow | undefined): AiSessionRow | null {
  if (!row) return null;
  return {
    id: row.id,
    storeId: row.store_id,
    deviceId: row.device_id,
    userId: row.user_id,
    admissionId: row.admission_id,
    expiresAt: row.expires_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
  };
}

export class AiSessionsRepository implements AiSessionStore {
  async lockMintKey(client: PoolClient, scope: DeviceScope, keyHash: Buffer): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `cashier_ai_session_key:${scope.tenantId}:${scope.deviceId}:${keyHash.toString("hex")}`,
    ]);
  }

  async findByMintKey(client: PoolClient, scope: DeviceScope, keyHash: Buffer): Promise<AiSessionRow | null> {
    const r = await client.query<SessionDbRow>(
      `SELECT ${SESSION_COLUMNS} FROM ai_operator_sessions
        WHERE tenant_id = $1 AND device_id = $2 AND mint_key_hash = $3
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [scope.tenantId, scope.deviceId, keyHash],
    );
    return toSession(r.rows[0]);
  }

  async findByToken(client: PoolClient, tenantId: string, tokenHash: Buffer): Promise<AiSessionRow | null> {
    const r = await client.query<SessionDbRow>(
      `SELECT ${SESSION_COLUMNS} FROM ai_operator_sessions WHERE tenant_id = $1 AND token_hash = $2`,
      [tenantId, tokenHash],
    );
    return toSession(r.rows[0]);
  }

  async readAdmission(client: PoolClient, tenantId: string, admissionId: string): Promise<AdmissionState | null> {
    const r = await client.query<{
      store_id: string;
      device_id: string;
      user_id: string;
      expires_at: Date;
      ended_at: Date | null;
      end_reason: AdmissionEndReason | null;
    }>(
      `SELECT store_id, device_id, user_id, expires_at, ended_at, end_reason
         FROM cashier_admissions WHERE tenant_id = $1 AND id = $2`,
      [tenantId, admissionId],
    );
    const row = r.rows[0];
    if (!row) return null;
    return {
      storeId: row.store_id,
      deviceId: row.device_id,
      userId: row.user_id,
      expiresAt: row.expires_at,
      endedAt: row.ended_at,
      endReason: row.end_reason,
    };
  }

  async supersede(client: PoolClient, tenantId: string, admissionId: string, at: Date): Promise<SupersededSession[]> {
    const r = await client.query<{ id: string; end_reason: "superseded" | "expired" }>(
      `UPDATE ai_operator_sessions
          SET ended_at = GREATEST($3::timestamptz, created_at),
              end_reason = CASE WHEN expires_at <= $3::timestamptz THEN 'expired' ELSE 'superseded' END
        WHERE tenant_id = $1 AND admission_id = $2 AND ended_at IS NULL
        RETURNING id, end_reason`,
      [tenantId, admissionId, at],
    );
    return r.rows.map((row) => ({ id: row.id, reason: row.end_reason }));
  }

  async insert(client: PoolClient, s: NewAiSession): Promise<void> {
    await client.query(
      `INSERT INTO ai_operator_sessions
         (id, tenant_id, store_id, device_id, user_id, admission_id, token_hash, mint_key_hash, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz)`,
      [
        s.id,
        s.scope.tenantId,
        s.scope.storeId,
        s.scope.deviceId,
        s.userId,
        s.admissionId,
        s.tokenHash,
        s.mintKeyHash,
        s.at,
        s.expiresAt,
      ],
    );
  }

  async reissue(client: PoolClient, tenantId: string, id: string, tokenHash: Buffer): Promise<boolean> {
    const r = await client.query(
      `UPDATE ai_operator_sessions SET token_hash = $3
        WHERE tenant_id = $1 AND id = $2 AND ended_at IS NULL`,
      [tenantId, id, tokenHash],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async end(client: PoolClient, tenantId: string, end: SessionEnd): Promise<boolean> {
    // GREATEST: a clock that stepped back must not break `ended_at >= created_at`.
    const r = await client.query(
      `UPDATE ai_operator_sessions
          SET ended_at = GREATEST($3::timestamptz, created_at), end_reason = $4
        WHERE tenant_id = $1 AND id = $2 AND ended_at IS NULL`,
      [tenantId, end.id, end.at, end.reason],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async endOwned(client: PoolClient, scope: DeviceScope, id: string, at: Date): Promise<AiSessionRow | null> {
    const r = await client.query<SessionDbRow>(
      `UPDATE ai_operator_sessions
          SET ended_at = GREATEST($4::timestamptz, created_at),
              end_reason = CASE WHEN expires_at <= $4::timestamptz THEN 'expired' ELSE 'client_end' END
        WHERE tenant_id = $1 AND device_id = $2 AND id = $3 AND ended_at IS NULL
        RETURNING ${SESSION_COLUMNS}`,
      [scope.tenantId, scope.deviceId, id, at],
    );
    return toSession(r.rows[0]);
  }
}
