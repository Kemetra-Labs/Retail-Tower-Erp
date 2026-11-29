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
type AuthorizationLossTrigger =
  | "membership_revoked"
  | "membership_updated"
  | "store_deleted"
  | "tenant_deleted";

/** Who made the change; both are optional (a platform or system change has no tenant user). */
interface AuthorizationLossActor {
  readonly actorUserId: string | null;
  readonly requestId: string | null;
}

/** An admission this call ended with `authorization_revoked`. */
interface EndedAdmission {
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
  const endedStores: string[] = [];
  for (const storeId of stores) {
    const cause = await authorizationLoss(client, input.tenantId, storeId, input.userId);
    if (cause === null) continue;
    const rows = await endCashier(client, input, storeId, input.userId, at, cause);
    if (rows.length > 0) endedStores.push(storeId);
    ended.push(...rows);
  }
  // Only a store whose row THIS call ended is recorded by that end. A row read as live may have been closed by a
  // device end (which takes the cashier lock, not this user lock) while we waited for its cashier lock: that store
  // then needs a marker like any store with no live admission (RT-1621 review).
  await recordLossesWithoutAdmission(client, input, endedStores, at);
  return ended;
}

/**
 * RT-1621 (RT-1620 option 4): the losses a live membership row keeps and no ended admission can record. A role moved
 * away from `store_staff`, or a store removed from the cashier's access, at a store where the cashier was admitted
 * before but holds NO live admission now, leaves no recorded time: once the authorization is restored, the quarantine
 * repair could no longer tell that a claimed time fell inside the gap. One marker per such store records it, at the
 * same clock reading as the ends. A revoked membership needs none (`revoked_at` bounds it), nor does an inactive store
 * (the store's own state is read live). A user never admitted at the store gets none: the repair keeps the
 * membership-only rule for them. The user lock (held EXCLUSIVE) keeps any admit of this user out until commit, so no
 * admission can appear at these stores meanwhile and they need no cashier lock. A loss already recorded and not yet
 * superseded by a later admission is not written again (a repeated change while the loss lasts).
 */
const MARKED_LOSSES: ReadonlySet<RefusalReason> = new Set(["role_ineligible", "store_not_accessible"]);

const PAST_STORES_SQL = `
  SELECT DISTINCT store_id FROM cashier_admissions
   WHERE tenant_id = $1 AND user_id = $2 AND store_id <> ALL($3::uuid[])
   ORDER BY store_id`;

const INSERT_LOSS_SQL = `
  INSERT INTO cashier_authorization_losses (tenant_id, store_id, user_id, lost_at, cause)
  SELECT $1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5
   WHERE NOT EXISTS (
     SELECT 1 FROM cashier_authorization_losses l
      WHERE l.tenant_id = $1::uuid AND l.store_id = $2::uuid AND l.user_id = $3::uuid
        AND l.lost_at > (SELECT max(a.created_at) FROM cashier_admissions a
                          WHERE a.tenant_id = $1::uuid AND a.store_id = $2::uuid AND a.user_id = $3::uuid)
        -- Only an earlier marker already bounds this loss: if the clock stepped back, a marker later than the new
        -- instant would not cover a claim between the two, so the new loss is written (CodeRabbit, PR #945).
        AND l.lost_at <= $4::timestamptz
   )`;

async function recordLossesWithoutAdmission(
  client: PoolClient,
  input: { readonly tenantId: string; readonly userId: string },
  liveStores: readonly string[],
  at: Date,
): Promise<void> {
  const past = await client.query<{ store_id: string }>(PAST_STORES_SQL, [input.tenantId, input.userId, [...liveStores]]);
  for (const { store_id: storeId } of past.rows) {
    const cause = await authorizationLoss(client, input.tenantId, storeId, input.userId);
    if (cause === null || !MARKED_LOSSES.has(cause)) continue;
    await client.query(INSERT_LOSS_SQL, [input.tenantId, storeId, input.userId, at, cause]);
  }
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
 * End the cashier's live row(s) at one store, under the held cashier lock, with `authorization_revoked` whatever the
 * row's expiry: a row that expired before the change but was not yet ended lazily still records the boundary, so the
 * quarantine repair and the verifier can tell that the cashier lost authorization at this instant (RT-1619 review).
 * The verifier keeps today's tolerance at such a row's earlier expiry (`ended_at > expires_at`). One audit row per
 * admission ended: the acting user, the cashier, the store, the device, the closed-set trigger and cause. Identifiers
 * and categories only (Constitution §XIII, §XIV).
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
        SET ended_at = $4::timestamptz, end_reason = 'authorization_revoked'
      WHERE tenant_id = $1 AND store_id = $2 AND user_id = $3 AND ended_at IS NULL
      RETURNING id, store_id, user_id, device_id`,
    [input.tenantId, storeId, userId, at],
  );
  const ended: EndedAdmission[] = [];
  for (const row of r.rows) {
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
