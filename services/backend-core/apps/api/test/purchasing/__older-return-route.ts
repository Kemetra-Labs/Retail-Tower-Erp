/**
 * What `consoleCreateSupplierReturn` runs, for the service-level specs. Since RTV-46 it records only what the tenant's
 * write-off limit lets one person do, so those specs, which are not about approval, set the limit to `none`.
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import type { Pool } from 'pg';

import type { MembershipRepository } from '../../src/context';
import { SupplierReturnRequestsService } from '../../src/purchasing/supplier-return-requests.service';
import { SupplierReturnService } from '../../src/purchasing/supplier-returns.service';

export function olderReturnRoute(pool: Pool, memberships: MembershipRepository) {
  // The specs' role stubs answer the role only: recording also asks whether the person still reaches the store.
  const reaching = {
    findRoleCodeForUserInTenant: memberships.findRoleCodeForUserInTenant.bind(memberships),
    findActiveMembership: async () => ({ membershipId: 'membership', storeAccessKind: 'all' }),
    canAccessStore: async () => true,
  } as unknown as MembershipRepository;
  const documents = new SupplierReturnService(pool, memberships);
  const requests = new SupplierReturnRequestsService(pool, reaching, documents, null);
  return {
    create: requests.create.bind(requests),
    createReturn: requests.createReturn.bind(requests),
    listReturns: documents.listReturns.bind(documents),
  };
}

export async function setNoWriteOffLimit(admin: Pool, tenantId: string, userId: string): Promise<void> {
  await admin.query(
    `INSERT INTO tenant_inventory_settings
       (tenant_id, write_off_limit_mode, write_off_limit_amount, write_off_limit_changed_at, write_off_limit_changed_by,
        write_off_limit_reason, updated_by)
     VALUES ($1, 'none', NULL, now(), $2, 'fixture', $2)
     ON CONFLICT (tenant_id) DO UPDATE
       SET write_off_limit_mode = 'none', write_off_limit_amount = NULL, write_off_limit_changed_at = now(),
           write_off_limit_changed_by = $2, write_off_limit_reason = 'fixture'`,
    [tenantId, userId],
  );
}
