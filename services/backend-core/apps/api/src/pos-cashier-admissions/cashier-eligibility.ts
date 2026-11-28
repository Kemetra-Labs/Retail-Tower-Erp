/**
 * Cashier eligibility and roster for the device's store (RT-113 BC2, D2 /
 * D11).
 *
 * A cashier may be admitted — and appears in the roster — iff, in the
 * device's tenant and store:
 *
 *   - the membership is active (not revoked, not soft-deleted);
 *   - the user is not deleted;
 *   - the role is the POS-eligible cashier role, `store_staff` (the role the
 *     operator roster maps to POS `cashier`, FR-015);
 *   - the store is active (not soft-deleted, `is_active`);
 *   - the user can access the store (`store_access_kind = 'all'`, or a
 *     `store_access` row for it);
 *   - the user has an ACTIVE identity link and a display name (the roster's
 *     `operator_id` — the link's subject — and `display_name` are required on
 *     the wire).
 *
 * Suspension (RT-1138) is NOT part of this set. A cashier suspended at the
 * store is not admitted (`isSuspended`, checked by the admission flow only) and
 * is moved from `cashiers` to `suspended` in the roster. `check` is also used
 * to attribute a sale to its cashier and for the sale-history, tracked-line and
 * voucher guards, and a sale rung before the suspension must still sync, so
 * suspension never makes `check` refuse.
 *
 * These are the existing predicates of `PosOperatorsService` (membership /
 * store access / the store_staff roster query) applied to the device's scope.
 * The membership queries run on the caller's tenant-scoped client, under RLS.
 * The identity links are tenant-agnostic and are read through `linkReader`
 * (production: the auth-lookup pool, the role documented to read
 * `external_identity_links`); without one the caller's client reads them. The
 * roster and the admission check share one predicate set so the roster is
 * exactly the admissible set.
 */
import type { PoolClient } from "pg";

import { activeLinkSubjects, type LinkQueryable } from "../auth/identity-link-lookup";
import type { RosterEntry, SuspendedRosterEntry } from "./dto";
import type { DeviceScope } from "./device-scope";

/** The POS-eligible cashier role (the roster's `cashier`). */
export const CASHIER_ROLE_CODE = "store_staff";

/** Server-side refusal categories. Logged and audited; never returned. */
export type RefusalReason =
  | "membership_inactive"
  | "user_deleted"
  | "role_ineligible"
  | "store_inactive"
  | "store_not_accessible"
  | "profile_incomplete";

/** A refusal of the admission flow: the eligibility causes, plus a suspension (RT-1138). */
export type AdmissionRefusalReason = RefusalReason | "suspended" | "admission_ended";

export type Eligibility =
  | { readonly eligible: true; readonly displayName: string; readonly operatorId: string }
  | { readonly eligible: false; readonly reason: RefusalReason };

/** One row per active membership of the user in the device's tenant. */
export interface EligibilityRow {
  readonly user_deleted: boolean;
  readonly display_name: string | null;
  readonly operator_id: string | null;
  readonly role_eligible: boolean;
  readonly store_active: boolean;
  readonly store_accessible: boolean;
}

const RULES: ReadonlyArray<readonly [RefusalReason, (row: EligibilityRow) => boolean]> = [
  ["user_deleted", (row) => !row.user_deleted],
  ["role_ineligible", (row) => row.role_eligible],
  ["store_inactive", (row) => row.store_active],
  ["store_not_accessible", (row) => row.store_accessible],
  ["profile_incomplete", (row) => row.operator_id !== null && row.display_name !== null],
];

/**
 * RT-1619: the predicates a MEMBERSHIP change can cost the cashier: the user, the role and the store access (and an
 * inactive membership, no row). A profile gap is not a loss of authorization, and a store that is already inactive is
 * not one either: a no-loss update (the same role again) at an inactive store must end nothing. A store's own end
 * (deletion) is the separate `endAdmissionsForStore` path.
 */
const AUTHORIZATION_RULES = RULES.filter(([reason]) => reason !== "profile_incomplete" && reason !== "store_inactive");

/** Classify an eligibility row; the first failing rule names the cause. */
export function classifyEligibility(row: EligibilityRow | undefined): Eligibility {
  if (!row) return { eligible: false, reason: "membership_inactive" };
  const failed = RULES.find(([, passes]) => !passes(row));
  if (failed) return { eligible: false, reason: failed[0] };
  return { eligible: true, displayName: row.display_name!, operatorId: row.operator_id! };
}

/** Store access for membership `m` and store `$store`. */
const STORE_ACCESSIBLE_SQL = `(
  m.store_access_kind = 'all'
  OR EXISTS (SELECT 1 FROM store_access sa WHERE sa.membership_id = m.id AND sa.store_id = $2)
)`;

/** Store `$store` of tenant `$tenant` is live. */
const STORE_ACTIVE_SQL = `EXISTS (
  SELECT 1 FROM stores s
   WHERE s.id = $2 AND s.tenant_id = $1 AND s.deleted_at IS NULL AND s.is_active
)`;

/** RT-1138: user `m.user_id` is suspended at store `$2` of tenant `$1`. No row = not suspended. */
const SUSPENDED_SQL = `EXISTS (
  SELECT 1 FROM cashier_suspensions cs
   WHERE cs.tenant_id = $1 AND cs.store_id = $2 AND cs.user_id = m.user_id AND cs.status = 'suspended'
)`;

const ACTIVE_MEMBERSHIP_SQL = `m.tenant_id = $1 AND m.revoked_at IS NULL AND m.deleted_at IS NULL`;

const ELIGIBILITY_SQL = `
  SELECT u.deleted_at IS NOT NULL                AS user_deleted,
         u.display_name                          AS display_name,
         r.code = '${CASHIER_ROLE_CODE}'         AS role_eligible,
         ${STORE_ACTIVE_SQL}                     AS store_active,
         ${STORE_ACCESSIBLE_SQL}                 AS store_accessible
    FROM memberships m
    JOIN roles r ON r.id = m.role_id
    JOIN users u ON u.id = m.user_id
   WHERE ${ACTIVE_MEMBERSHIP_SQL}
     AND m.user_id = $3
   LIMIT 1`;

const ROSTER_SQL = `
  SELECT u.id AS user_id, u.display_name AS display_name,
         ${SUSPENDED_SQL} AS suspended
    FROM memberships m
    JOIN roles r ON r.id = m.role_id
    JOIN users u ON u.id = m.user_id
   WHERE ${ACTIVE_MEMBERSHIP_SQL}
     AND r.code = '${CASHIER_ROLE_CODE}'
     AND u.deleted_at IS NULL
     AND u.display_name IS NOT NULL
     AND ${STORE_ACTIVE_SQL}
     AND ${STORE_ACCESSIBLE_SQL}
   ORDER BY u.display_name, u.id`;

/** The cashier roster: the admissible cashiers, and those suspended at the store (RT-1138). */
export interface CashierRoster {
  readonly cashiers: RosterEntry[];
  readonly suspended: SuspendedRosterEntry[];
}

type MembershipFacts = Omit<EligibilityRow, "operator_id">;

/**
 * RT-1619: why a cashier no longer holds authorization at a store, or null while they do. Reads the same
 * predicates as `check` (membership active, user live, `store_staff`, store access) on the
 * caller's tenant-scoped client, without the identity-link and profile reads and without the store's own state: a
 * missing profile or an already inactive store never ends an admission through a membership change. Run AFTER the change that may have removed the authorization, in its transaction.
 */
export async function authorizationLoss(
  client: PoolClient,
  tenantId: string,
  storeId: string,
  userId: string,
): Promise<RefusalReason | null> {
  const r = await client.query<MembershipFacts>(ELIGIBILITY_SQL, [tenantId, storeId, userId]);
  const facts = r.rows[0];
  if (!facts) return "membership_inactive";
  const row: EligibilityRow = { ...facts, operator_id: null };
  const failed = AUTHORIZATION_RULES.find(([, passes]) => !passes(row));
  return failed ? failed[0] : null;
}

/**
 * RT-1619 R2: the store's own state, the one eligibility predicate still evaluated for a sale covered by an
 * admission that ended with `authorization_revoked` (the predicates that caused the end are not).
 */
export async function storeInactiveCause(
  client: PoolClient,
  tenantId: string,
  storeId: string,
): Promise<"store_inactive" | null> {
  const r = await client.query<{ active: boolean }>(`SELECT ${STORE_ACTIVE_SQL} AS active`, [tenantId, storeId]);
  return r.rows[0]?.active === true ? null : "store_inactive";
}

export interface CashierEligibilityReader {
  check(client: PoolClient, scope: DeviceScope, userId: string): Promise<Eligibility>;
  /** RT-1138: the user is suspended at the device's store. Read by the admission flow only. */
  isSuspended(client: PoolClient, scope: DeviceScope, userId: string): Promise<boolean>;
  roster(client: PoolClient, scope: DeviceScope): Promise<CashierRoster>;
}

const IS_SUSPENDED_SQL = `
  SELECT 1 FROM cashier_suspensions
   WHERE tenant_id = $1 AND store_id = $2 AND user_id = $3 AND status = 'suspended'`;

export class CashierEligibilityRepository implements CashierEligibilityReader {
  constructor(
    /** Reads `external_identity_links`; the caller's own client when omitted. */
    private readonly linkReader?: LinkQueryable,
  ) {}

  async check(client: PoolClient, scope: DeviceScope, userId: string): Promise<Eligibility> {
    const r = await client.query<MembershipFacts>(ELIGIBILITY_SQL, [scope.tenantId, scope.storeId, userId]);
    const facts = r.rows[0];
    if (!facts) return classifyEligibility(undefined);
    const subjects = await activeLinkSubjects(this.linkReader ?? client, [userId]);
    return classifyEligibility({ ...facts, operator_id: subjects.get(userId) ?? null });
  }

  async isSuspended(client: PoolClient, scope: DeviceScope, userId: string): Promise<boolean> {
    const r = await client.query(IS_SUSPENDED_SQL, [scope.tenantId, scope.storeId, userId]);
    return (r.rowCount ?? 0) > 0;
  }

  async roster(client: PoolClient, scope: DeviceScope): Promise<CashierRoster> {
    const r = await client.query<{ user_id: string; display_name: string; suspended: boolean }>(ROSTER_SQL, [
      scope.tenantId,
      scope.storeId,
    ]);
    const subjects = await activeLinkSubjects(
      this.linkReader ?? client,
      r.rows.map((row) => row.user_id),
    );
    const cashiers: RosterEntry[] = [];
    const suspended: SuspendedRosterEntry[] = [];
    for (const row of r.rows) {
      const operatorId = subjects.get(row.user_id);
      if (operatorId === undefined) continue;
      if (row.suspended) suspended.push({ user_id: row.user_id, operator_id: operatorId });
      else cashiers.push({ user_id: row.user_id, operator_id: operatorId, display_name: row.display_name });
    }
    return { cashiers, suspended };
  }
}
