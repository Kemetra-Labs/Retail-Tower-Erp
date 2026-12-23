/**
 * The database half of the sensitive-move rule (RT-435 D2), shared by the
 * status move and, since RTV-29, by a manual movement that takes stock out of a
 * hold: the caller's role code is read inside the command's own transaction.
 */
import { ForbiddenException } from '@nestjs/common';
import type { PoolClient } from 'pg';

import type { MembershipRepository } from '../../context';
import { maySensitiveMove } from './position-event.rules';

/** 403 `sensitive_move_forbidden` unless the caller is owner / tenant_admin (or platform admin). */
export async function assertMaySensitiveMove(
  client: PoolClient,
  memberships: MembershipRepository,
  caller: { readonly tenantId: string; readonly userId: string; readonly isPlatformAdmin: boolean },
): Promise<void> {
  if (caller.isPlatformAdmin) return;
  const role = await memberships.findRoleCodeForUserInTenant(caller.userId, caller.tenantId, client);
  if (!maySensitiveMove(role, false)) {
    throw new ForbiddenException({
      code: 'sensitive_move_forbidden',
      message: 'Only an owner or tenant admin may move stock out of this status.',
    });
  }
}
