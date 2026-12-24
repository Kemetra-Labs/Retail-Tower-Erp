/**
 * RTV-96 — two more tenant A people with access to every store. A set that reaches beyond one store
 * needs an all-store author, approver and publisher, and `SES_ADMIN_SPEC` / `SES_OWNER_SPEC` of the
 * shared fixture are limited to STORE_A_X.
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import type { Pool } from "pg";

import { seedConsoleMember } from "../../_helpers/console-members";
import { TENANT_A } from "../../catalog/__support__/isolation-harness";

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;

/** tenant_admin, every store: the second person who approves. */
export const SES_ADMIN_ALL = id("96a15");
export const USER_ADMIN_ALL = id("96a12");
/** owner, every store: a third person who publishes. */
export const SES_PUBLISHER_ALL = id("96a25");

/** Call after `seedConsoleSalesFixture`, which creates the owner and tenant_admin roles. */
export async function seedAllStorePeople(admin: Pool): Promise<void> {
  await seedConsoleMember(admin, {
    tenantId: TENANT_A,
    userId: USER_ADMIN_ALL,
    email: "rtv96-admin-all@example.test",
    membershipId: id("96a13"),
    roleId: id("96a14"),
    roleCode: "tenant_admin",
    stores: "all",
    sessions: { [SES_ADMIN_ALL]: null },
  });
  await seedConsoleMember(admin, {
    tenantId: TENANT_A,
    userId: id("96a22"),
    email: "rtv96-publisher-all@example.test",
    membershipId: id("96a23"),
    roleId: id("96a24"),
    roleCode: "owner",
    stores: "all",
    sessions: { [SES_PUBLISHER_ALL]: null },
  });
}
