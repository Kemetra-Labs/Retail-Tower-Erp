/**
 * The tenant's write-off limit: Jira RTV-28, runtime of `getWriteOffLimit` / `setWriteOffLimit`.
 *
 * Stored in `tenant_inventory_settings.write_off_limit_*` (0165). A tenant that never chose reads as a limit of 0 with
 * `isDefault: true`, so every write-off needs a second person.
 *
 *  - Read: owner, tenant_admin and store_manager (and a platform admin): the people the limit applies to.
 *  - Write: the tenant's owner only, by their OWN active membership. A tenant admin records write-offs too, so letting
 *    them switch the check off would defeat it, and Retail Tower staff may not change a merchant's limit (owner decision
 *    2026-12-23, an exception to RT-1470). Every change needs a reason and is audited in its transaction
 *    (`inventory.write_off_limit.update`). Repeating the current choice writes nothing.
 */
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { runWithTenantContext } from '@data-pulse-2/db';
import type { Pool, PoolClient } from 'pg';

import { MembershipRepository } from '../../context';
import { PG_POOL } from '../../database';
import { writeAudit } from '../position-events/position-event.writer';
import { limitBody, type LimitBody } from './write-off-evidence';
import { writeOffLimitOf } from './write-off-limit.rules';
import { lockTenantSetting } from './write-off-locks';

/** Contract `WriteOffLimitSetting`. */
export interface WriteOffLimitSettingBody extends LimitBody {
  /** True when the tenant never chose a limit. */
  readonly isDefault: boolean;
  readonly reason: string | null;
  readonly changedAt: string | null;
  readonly changedBy: string | null;
}

/** Contract `SetWriteOffLimitCommand`; the amount is present exactly when the mode is `limit`. */
export type WriteOffLimitChoice = { readonly reason: string } & (
  | { readonly mode: 'none' }
  | { readonly mode: 'limit'; readonly limitAmount: string }
);

interface LimitRow {
  readonly mode: string | null;
  readonly amount: string | null;
  readonly reason: string | null;
  readonly changed_at: Date | null;
  readonly changed_by: string | null;
}

const COLUMNS = `write_off_limit_mode AS mode, write_off_limit_amount::text AS amount, write_off_limit_reason AS reason,
  write_off_limit_changed_at AS changed_at, write_off_limit_changed_by AS changed_by`;

function toBody(row: LimitRow | undefined): WriteOffLimitSettingBody {
  return {
    ...limitBody(writeOffLimitOf(row)),
    isDefault: (row?.mode ?? null) === null,
    reason: row?.reason ?? null,
    changedAt: row?.changed_at?.toISOString() ?? null,
    changedBy: row?.changed_by ?? null,
  };
}

async function readRow(client: PoolClient, tenantId: string): Promise<LimitRow | undefined> {
  const r = await client.query<LimitRow>(`SELECT ${COLUMNS} FROM tenant_inventory_settings WHERE tenant_id = $1`, [tenantId]);
  return r.rows[0];
}

@Injectable()
export class WriteOffLimitSettingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  get(tenantId: string): Promise<WriteOffLimitSettingBody> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) =>
      toBody(await readRow(client, tenantId)),
    );
  }

  set(caller: { readonly tenantId: string; readonly userId: string }, choice: WriteOffLimitChoice): Promise<WriteOffLimitSettingBody> {
    const { tenantId, userId } = caller;
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      await lockTenantSetting(client, tenantId, 'exclusive');
      const role = await this.memberships.findRoleCodeForUserInTenant(userId, tenantId, client);
      if (role !== 'owner') {
        throw new ForbiddenException({
          code: 'write_off_limit_owner_only',
          message: 'Only the owner of the business can change the write-off limit.',
        });
      }
      const before = toBody(await readRow(client, tenantId));
      const wanted = limitBody(
        writeOffLimitOf({ mode: choice.mode, amount: choice.mode === 'limit' ? choice.limitAmount : null }),
      );
      const unchanged = before.mode === wanted.mode && before.limitAmount === wanted.limitAmount;
      if (unchanged && !before.isDefault) return before;
      const r = await client.query<LimitRow>(
        `INSERT INTO tenant_inventory_settings
           (tenant_id, write_off_limit_mode, write_off_limit_amount, write_off_limit_reason, write_off_limit_changed_at,
            write_off_limit_changed_by, updated_by)
         VALUES ($1, $2, $3::numeric, $4, now(), $5, $5)
         ON CONFLICT (tenant_id) DO UPDATE
           SET write_off_limit_mode = EXCLUDED.write_off_limit_mode,
               write_off_limit_amount = EXCLUDED.write_off_limit_amount,
               write_off_limit_reason = EXCLUDED.write_off_limit_reason,
               write_off_limit_changed_at = EXCLUDED.write_off_limit_changed_at,
               write_off_limit_changed_by = EXCLUDED.write_off_limit_changed_by,
               updated_by = EXCLUDED.updated_by
         RETURNING ${COLUMNS}`,
        [tenantId, wanted.mode, wanted.limitAmount, choice.reason.trim(), userId],
      );
      const row = r.rows[0];
      if (!row) throw new Error('WriteOffLimitSettingService: settings upsert returned no row');
      const after = toBody(row);
      await writeAudit(client, {
        tenantId,
        userId,
        action: 'inventory.write_off_limit.update',
        targetType: 'tenant_inventory_settings',
        targetId: tenantId,
        metadata: {
          old: { mode: before.mode, limitAmount: before.limitAmount, isDefault: before.isDefault },
          new: { mode: after.mode, limitAmount: after.limitAmount },
          reason: after.reason,
        },
      });
      return after;
    });
  }
}
