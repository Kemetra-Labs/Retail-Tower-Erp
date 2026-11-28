/**
 * Ending cashier admissions on loss of authorization — RT-1619 (decisions D1 to D5 of RT-1618, owner
 * approval of the gated migration 0142 and contract change: RT-1619 comment 19264).
 *
 * When a cashier loses effective eligibility at a store (membership revoked, role changed away from
 * `store_staff`, store access removed, store deleted, tenant deleted), their live admissions end IN THE
 * SAME TRANSACTION as the triggering change, with `end_reason = 'authorization_revoked'`. These are
 * plain functions over the caller's tenant-scoped `PoolClient`, called by the modules that own those
 * changes, so the change, the end and their audit rows commit or roll back together. (A central helper,
 * not a database trigger: the audit rows need the acting user, the order of the locks must be explicit,
 * and a trigger would be a second authority hidden from the code that owns each change.)
 *
 * Concurrency. Locks are taken before anything is read, in one fixed order, and never the idempotency-key
 * lock (admit takes: key, tenant SHARED, user SHARED, store SHARED, cashier):
 *
 *   1. the user's (or the store's, or the tenant's) authorization lock EXCLUSIVE: it waits for every admit
 *      already in flight for that user (store, tenant) and blocks later ones until this transaction
 *      commits, so a concurrent admit or renew can neither slip an admission past the end nor be ended
 *      unseen. The store lock MUST be taken before the stores row is locked `FOR UPDATE`
 *      (`lockStoreAuthorization`, called by both deletion paths first): an admit's INSERT takes `FOR KEY
 *      SHARE` on that row (the store FK), so the opposite order would deadlock;
 *   2. the cashier lock of every affected (store, user), in ascending store id, then user id;
 *   3. the clock, read once, AFTER the locks; the end instant is that reading.
 *
 * A later admit then reads the changed state and is refused. User disablement (`users.deleted_at`) has no
 * write path in the application today, so it is not a trigger here: the verifier's live recheck covers it.
 * Suspension ends nothing (RT-1138): it is not a trigger.
 */
import type { PoolClient } from "pg";

import { ADMISSION_AUDIT_ACTIONS, AdmissionAuditRepository } from "./cashier-admissions.audit";
import {
  authorizationLock,
  cashierLockKey,
  storeAuthorizationLockKey,
  tenantAuthorizationLockKey,
  userAuthorizationLockKey,
} from "./cashier-admissions.repository";
import { authorizationLoss, type RefusalReason } from "./cashier-eligibility";

/** The change that cost the cashier their authorization. A closed set, written into the audit row. */
export type AuthorizationLossTrigger =
  | "membership_revoked"
  | "membership_updated"
  | "store_deleted"
  | "tenant_deleted";

/** Who made the change; both are optional (a platform or system change has no tenant user). */
export interface AuthorizationLossActor {
  readonly actorUserId: string | null;
  readonly requestId: string | null;
}

/** An admission this call ended with `authorization_revoked`. */
export interface EndedAdmission {
  readonly admissionId: string;
  readonly storeId: string;
  readonly userId: string;
  readonly deviceId: string;
}

interface LiveRow {
  readonly store_id: string;
  readonly user_id: string;
}

interface EndedRow {
  readonly id: string;
  readonly store_id: string;
  readonly user_id: string;
  readonly device_id: string;
  readonly end_reason: string;
}

const audit = new AdmissionAuditRepository();

type EndContext = { readonly tenantId: string; readonly trigger: AuthorizationLossTrigger } & AuthorizationLossActor;

const byStoreThenUser = (a: LiveRow, b: LiveRow): number =>
  a.store_id === b.store_id ? a.user_id.localeCompare(b.user_id) : a.store_id.localeCompare(b.store_id);

/**
 * End the user's live admissions at every store where the user no longer holds authorization. Call it
 * AFTER the membership change, in the same transaction. A store the user still holds is left alone, so a
 * role or store-access change ends only the stores that were lost; a change that loses nothing ends nothing.
 */
export async function endAdmissionsForUser(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly trigger: Extract<AuthorizationLossTrigger, "membership_revoked" | "membership_updated">;
  } & AuthorizationLossActor,
): Promise<EndedAdmission[]> {
  await authorizationLock(client, userAuthorizationLockKey(input.tenantId, input.userId), "exclusive");
  const live = await liveRows(client, "user_id = $2", [input.tenantId, input.userId]);
  const stores = [...new Set(live.map((row) => row.store_id))].sort();
  for (const storeId of stores) {
    await authorizationLock(client, cashierLockKey(input.tenantId, storeId, input.userId), "exclusive");
  }
  const at = await clock(client);
  const ended: EndedAdmission[] = [];
  for (const storeId of stores) {
    const cause = await authorizationLoss(client, input.tenantId, storeId, input.userId);
    if (cause === null) continue;
    ended.push(...(await endCashier(client, input, storeId, input.userId, at, cause)));
  }
  return ended;
}

/**
 * Take the store's authorization lock EXCLUSIVE. A store deletion calls it BEFORE it locks the stores row
 * `FOR UPDATE` (see the header); `endAdmissionsForStore` takes it again, which is free inside one transaction.
 */
export async function lockStoreAuthorization(client: PoolClient, tenantId: string, storeId: string): Promise<void> {
  await authorizationLock(client, storeAuthorizationLockKey(tenantId, storeId), "exclusive");
}

/** End every live admission at a deleted store. Call it AFTER the soft delete, in the same transaction. */
export async function endAdmissionsForStore(
  client: PoolClient,
  input: { readonly tenantId: string; readonly storeId: string } & AuthorizationLossActor,
): Promise<EndedAdmission[]> {
  await authorizationLock(client, storeAuthorizationLockKey(input.tenantId, input.storeId), "exclusive");
  const live = await liveRows(client, "store_id = $2", [input.tenantId, input.storeId]);
  return await endAll(client, { ...input, trigger: "store_deleted" }, live);
}

/**
 * End every live admission of a deleted tenant. Call it AFTER the soft delete, in the same transaction. The
 * tenant lock is EXCLUSIVE and every admit holds it SHARED, so no admit is in flight when the live set is
 * read: there is no unseen row to miss, whichever store it was for.
 */
export async function endAdmissionsForTenant(
  client: PoolClient,
  input: { readonly tenantId: string } & AuthorizationLossActor,
): Promise<EndedAdmission[]> {
  await authorizationLock(client, tenantAuthorizationLockKey(input.tenantId), "exclusive");
  const live = await liveRows(client, "TRUE", [input.tenantId]);
  return await endAll(client, { ...input, trigger: "tenant_deleted" }, live);
}

/** A deleted store or tenant ends every live admission, whatever the cashier's own eligibility. */
async function endAll(client: PoolClient, input: EndContext, live: readonly LiveRow[]): Promise<EndedAdmission[]> {
  const cashiers = [...live].sort(byStoreThenUser);
  for (const row of cashiers) {
    await authorizationLock(client, cashierLockKey(input.tenantId, row.store_id, row.user_id), "exclusive");
  }
  const at = await clock(client);
  const ended: EndedAdmission[] = [];
  for (const row of cashiers) {
    ended.push(...(await endCashier(client, input, row.store_id, row.user_id, at, "store_inactive")));
  }
  return ended;
}

async function liveRows(client: PoolClient, predicate: string, params: unknown[]): Promise<LiveRow[]> {
  const r = await client.query<LiveRow>(
    `SELECT DISTINCT store_id, user_id FROM cashier_admissions
      WHERE tenant_id = $1 AND ended_at IS NULL AND ${predicate}`,
    params,
  );
  return r.rows;
}

async function clock(client: PoolClient): Promise<Date> {
  const r = await client.query<{ at: Date }>("SELECT clock_timestamp() AS at");
  return r.rows[0]!.at;
}

/**
 * End the cashier's live row(s) at one store, under the held cashier lock. A row already past its
 * `expires_at` is ended as `expired`, as lazy expiry would: it is not an authorization end, so it is
 * neither audited as one nor returned. One audit row per admission ended by authorization loss: the
 * acting user, the cashier, the store, the device, the closed-set trigger and cause. Identifiers and
 * categories only (Constitution §XIII, §XIV).
 */
async function endCashier(
  client: PoolClient,
  input: EndContext,
  storeId: string,
  userId: string,
  at: Date,
  cause: RefusalReason,
): Promise<EndedAdmission[]> {
  const r = await client.query<EndedRow>(
    `UPDATE cashier_admissions
        SET ended_at = $4::timestamptz,
            end_reason = CASE WHEN expires_at <= $4::timestamptz THEN 'expired' ELSE 'authorization_revoked' END
      WHERE tenant_id = $1 AND store_id = $2 AND user_id = $3 AND ended_at IS NULL
      RETURNING id, store_id, user_id, device_id, end_reason`,
    [input.tenantId, storeId, userId, at],
  );
  const ended: EndedAdmission[] = [];
  for (const row of r.rows) {
    if (row.end_reason !== "authorization_revoked") continue;
    await audit.record(client, {
      scope: { tenantId: input.tenantId, storeId: row.store_id, deviceId: row.device_id },
      action: ADMISSION_AUDIT_ACTIONS.endedAuthorizationRevoked,
      actorUserId: input.actorUserId,
      targetId: row.id,
      requestId: input.requestId,
      metadata: { user_id: row.user_id, device_id: row.device_id, trigger: input.trigger, cause },
    });
    ended.push({ admissionId: row.id, storeId: row.store_id, userId: row.user_id, deviceId: row.device_id });
  }
  return ended;
}
