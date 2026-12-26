/**
 * RTV-166 — the shop name a slip that is not a sale receipt prints (shift and
 * cash movement slips, the return of another till's sale): the store's saved
 * name, else the one typed at pairing; null when unpaired or neither has one.
 */
import type { DatabaseHandle } from '../db/client.js';
import { createDetailsCache } from './details-cache.js';

interface AssignmentRow {
  tenant_id: string;
  branch_id: string;
  branch_name: string | null;
}

export function printedBranchName(db: DatabaseHandle): string | null {
  const row = (
    db.prepare(
      'SELECT tenant_id, branch_id, branch_name FROM terminal_assignment WHERE id = 1',
    ) as { get(): AssignmentRow | undefined }
  ).get();
  if (row === undefined) return null;
  const saved = createDetailsCache(db).read({ tenantId: row.tenant_id, branchId: row.branch_id });
  return saved?.details.branchName ?? row.branch_name;
}
