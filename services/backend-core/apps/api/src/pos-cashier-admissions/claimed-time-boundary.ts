/**
 * RT-1619 (R4): the repair of a quarantined sale must not attribute a sale to a cashier on client time alone,
 * past the instant the cashier lost their authorization.
 *
 * `wasTenantMemberAt` (memberships) bounds a claimed time by the membership's own lifetime, which only knows a
 * REVOKE (`revoked_at`): a role change away from `store_staff` or the removal of a store leaves the membership
 * live, so a sale claiming a time after that instant would pass it. The server-recorded boundary is the end of
 * the cashier's admission with `end_reason = 'authorization_revoked'` (migration 0142), written in the same
 * transaction as the change (`cashier-authorization-end.ts`). This port answers: does the claimed time lie PAST
 * such a boundary at this store, with no later server-recorded admission superseding it?
 *
 *   past the boundary  <=>  there is an admission of the cashier at the store, ended with
 *                           `authorization_revoked` at or before the claimed time, AND the cashier has no
 *                           LATER admission at the store that began after that end and at or before the
 *                           claimed time.
 *
 * A later admission SUPERSEDES the boundary: once the server has admitted the cashier again (a re-grant), an old
 * revoke no longer gates a claimed time after that new admission began, so a re-authorized cashier is not
 * refused forever (RT-1619 review). A claimed time between the boundary and the first new admission has no server
 * evidence and is refused.
 * A cashier who never lost authorization at the store has no such row, so nothing changes for them. A claimed time
 * inside the revoked admission's own window is not past the boundary (it is the legitimate pre-revocation sale);
 * the window sits inside the server's last confirmed renewal plus the admission TTL (`expires_at`), so the
 * "last server-confirmed renewal" bound of R4 holds by construction for it. Insufficient evidence is a refusal,
 * as for the verifier (R4), and the item stays in quarantine.
 *
 * A loss with NO recorded time: the cashier held no live admission when their role or store access was removed (an
 * admission that ended normally before the change is not touched by the ender). Then, while the cashier is still
 * without that role or access, a claimed time counts only if an admission of the cashier at the store covers it
 * exactly; when the cashier's admissions there had all ended before the claim, it is past an unrecorded boundary and
 * refused (fail closed, R4). A user never admitted at the store keeps the membership-only rule.
 *
 * RT-1621 (RT-1620 option 4): since migration 0143 such a loss IS recorded, as a marker in
 * `cashier_authorization_losses` written by `endAdmissionsForUser` at stores where the cashier was admitted before. The
 * marker is a boundary like the revoked admission, so a claimed time inside the gap stays refused after the role or
 * access is restored. A loss from before 0143 has no marker: the fallback above still covers it while the loss lasts,
 * and a loss already restored before 0143 is the accepted residual (owner decision, fail-open, RT-1620 c19304).
 *
 * Runs on the caller's tenant-scoped client (RLS); reads `cashier_admissions` and the eligibility facts.
 */
import type { PoolClient } from "pg";

import { authorizationLoss, type RefusalReason } from "./cashier-eligibility";

/**
 * A loss a membership change leaves on a LIVE membership row, so `wasTenantMemberAt` cannot see it (a revoked
 * membership is bounded by its own `revoked_at` there). No time of the loss is recorded when the cashier held no live
 * admission at that moment, so the repair needs server evidence for the claimed time instead (RT-1619 review).
 */
const LOSS_WITHOUT_TIME: ReadonlySet<RefusalReason> = new Set(["role_ineligible", "store_not_accessible", "user_deleted"]);

/**
 * The cashier's POS evidence at the store around the instant: whether an admission covers it exactly (no tolerance),
 * and whether one had already ended at or before it (the cashier worked this store, and their last evidence stops
 * before the claim). A user never admitted at the store (an owner named on a sale, say) has neither: the repair then
 * keeps today's membership-only rule.
 */
const EVIDENCE_SQL = `
  SELECT EXISTS (
           SELECT 1 FROM cashier_admissions
            WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND user_id = $3::uuid
              AND created_at <= $4::timestamptz
              AND $4::timestamptz < LEAST(ended_at, expires_at)
         ) AS covered,
         EXISTS (
           SELECT 1 FROM cashier_admissions
            WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND user_id = $3::uuid
              AND LEAST(ended_at, expires_at) <= $4::timestamptz
         ) AS ended_before`;

/**
 * The recorded boundaries: an admission ended `authorization_revoked`, and (RT-1621) a loss marker written when the
 * cashier held no live admission at the store (`cashier_authorization_losses`). The same supersession rule holds for
 * both: an admission that began after the boundary and at or before the claimed time lifts it.
 */
const PAST_BOUNDARY_SQL = `
  SELECT EXISTS (
    SELECT 1
      FROM (
        SELECT r.ended_at AS at
          FROM cashier_admissions r
         WHERE r.tenant_id = $1::uuid AND r.store_id = $2::uuid AND r.user_id = $3::uuid
           AND r.end_reason = 'authorization_revoked'
           AND r.ended_at <= $4::timestamptz
        UNION ALL
        SELECT l.lost_at AS at
          FROM cashier_authorization_losses l
         WHERE l.tenant_id = $1::uuid AND l.store_id = $2::uuid AND l.user_id = $3::uuid
           AND l.lost_at <= $4::timestamptz
      ) b
     WHERE NOT EXISTS (
       SELECT 1 FROM cashier_admissions n
        WHERE n.tenant_id = $1::uuid AND n.store_id = $2::uuid AND n.user_id = $3::uuid
          AND n.created_at > b.at
          AND n.created_at <= $4::timestamptz
     )
  ) AS past_boundary`;

export async function claimedTimeAfterAuthorizationBoundary(
  client: PoolClient,
  cashier: { readonly tenantId: string; readonly storeId: string; readonly userId: string },
  claimedAt: Date,
): Promise<boolean> {
  const params = [cashier.tenantId, cashier.storeId, cashier.userId, claimedAt];
  const r = await client.query<{ past_boundary: boolean }>(PAST_BOUNDARY_SQL, params);
  if (r.rows[0]?.past_boundary === true) return true;
  // No recorded boundary. If the cashier has NOW lost their role or store access on a live membership, the loss left
  // no time (no live admission was there to end): only an admission covering the claimed time proves the cashier
  // held authorization then. Otherwise the claim rests on client time alone, which never attributes (R4).
  const loss = await authorizationLoss(client, cashier.tenantId, cashier.storeId, cashier.userId);
  if (loss === null || !LOSS_WITHOUT_TIME.has(loss)) return false;
  const evidence = (await client.query<{ covered: boolean; ended_before: boolean }>(EVIDENCE_SQL, params)).rows[0];
  return evidence?.covered !== true && evidence?.ended_before === true;
}
