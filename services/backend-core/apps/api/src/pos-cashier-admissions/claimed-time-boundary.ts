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
 * Runs on the caller's tenant-scoped client (RLS), reads only `cashier_admissions`.
 */
import type { PoolClient } from "pg";

const PAST_BOUNDARY_SQL = `
  SELECT EXISTS (
    SELECT 1
      FROM cashier_admissions r
     WHERE r.tenant_id = $1::uuid AND r.store_id = $2::uuid AND r.user_id = $3::uuid
       AND r.end_reason = 'authorization_revoked'
       AND r.ended_at <= $4::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM cashier_admissions n
          WHERE n.tenant_id = $1::uuid AND n.store_id = $2::uuid AND n.user_id = $3::uuid
            AND n.id <> r.id
            AND n.created_at > r.ended_at
            AND n.created_at <= $4::timestamptz
       )
  ) AS past_boundary`;

export async function claimedTimeAfterAuthorizationBoundary(
  client: PoolClient,
  cashier: { readonly tenantId: string; readonly storeId: string; readonly userId: string },
  claimedAt: Date,
): Promise<boolean> {
  const r = await client.query<{ past_boundary: boolean }>(PAST_BOUNDARY_SQL, [
    cashier.tenantId,
    cashier.storeId,
    cashier.userId,
    claimedAt,
  ]);
  return r.rows[0]?.past_boundary === true;
}
