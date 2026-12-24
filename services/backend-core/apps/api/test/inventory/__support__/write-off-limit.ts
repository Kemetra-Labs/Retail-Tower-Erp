/**
 * Test support for RTV-28. A tenant starts with a write-off limit of 0, so every movement or count that lowers stock is
 * refused until somebody chooses a limit. A suite with another subject switches the check off for its tenants here; the
 * default itself is proven in `test/inventory/write-off-approvals/`.
 */
import type { Provider } from '@nestjs/common';

import { SELL_PATH_PRICING_PORT } from '../../../src/catalog';

export async function switchWriteOffCheckOff(
  db: { query(text: string, values: unknown[]): Promise<unknown> },
  ...tenantIds: string[]
): Promise<void> {
  await db.query(
    `INSERT INTO tenant_inventory_settings
       (tenant_id, write_off_limit_mode, write_off_limit_reason, write_off_limit_changed_at,
        write_off_limit_changed_by, updated_by)
     SELECT t, 'none', 'test fixture', now(), t, t FROM unnest($1::uuid[]) AS t
     ON CONFLICT (tenant_id) DO UPDATE
       SET write_off_limit_mode = 'none', write_off_limit_amount = NULL, write_off_limit_reason = 'test fixture',
           write_off_limit_changed_at = now(), write_off_limit_changed_by = EXCLUDED.write_off_limit_changed_by`,
    [tenantIds],
  );
}

/** Evidence of a write-off is written once, also for a superuser; a suite that empties `stock_movements` between tests clears it here first. */
export async function deleteWriteOffEvidence(db: { query(text: string): Promise<unknown> }): Promise<void> {
  await db.query('BEGIN; SET LOCAL session_replication_role = replica; DELETE FROM write_off_records; COMMIT');
}

/** No price is known in a suite whose subject is not the write-off limit. */
export const NO_PRICING: Provider = { provide: SELL_PATH_PRICING_PORT, useValue: null };
