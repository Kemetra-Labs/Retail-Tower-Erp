/**
 * RTV-166 — the local copy of the store's receipt details (migration 0088).
 *
 * One row, no maximum age: an offline till prints the details it last saw. A row
 * of another tenant or branch (a re-pair elsewhere) is never answered, and a row
 * that no longer reads as the contract's details is treated as absent.
 *
 * The `DatabaseHandle` is injected so tests run on sql.js.
 */
import type { DatabaseHandle } from '../db/client.js';
import type { StoreScope } from '../store-read/store-scope.js';
import { readDetails, type ReceiptDetails } from './details-wire.js';

interface CachedDetails {
  readonly details: ReceiptDetails;
  /** The answer's ETag, or null when it carried none. */
  readonly etag: string | null;
  /** The till's clock when it was stored. */
  readonly fetchedAt: string;
}

export interface DetailsCache {
  /** The stored details of `scope`, else null (none, another store, or unreadable). */
  read(scope: StoreScope): CachedDetails | null;
  /** Replaces the single row. */
  write(scope: StoreScope, entry: CachedDetails): void;
}

interface Row {
  revision_id: string;
  branch_name: string;
  branch_address: string;
  tax_registration_id: string;
  etag: string | null;
  fetched_at: string;
}

interface PrepareGet<R> {
  get(...params: unknown[]): R | undefined;
}
interface PrepareRun {
  run(...params: unknown[]): unknown;
}

const SELECT_SQL = `
  SELECT revision_id, branch_name, branch_address, tax_registration_id, etag, fetched_at
  FROM store_receipt_details_cache WHERE id = 1 AND tenant_id = ? AND branch_id = ?`;

const REPLACE_SQL = `
  INSERT OR REPLACE INTO store_receipt_details_cache (id, tenant_id, branch_id, revision_id,
    branch_name, branch_address, tax_registration_id, etag, fetched_at)
  VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`;

export function createDetailsCache(db: DatabaseHandle): DetailsCache {
  return {
    read(scope) {
      const row = (db.prepare(SELECT_SQL) as PrepareGet<Row>).get(scope.tenantId, scope.branchId);
      if (row === undefined) return null;
      const details = readDetails({
        revisionId: row.revision_id,
        branchName: row.branch_name,
        branchAddress: row.branch_address,
        taxRegistrationId: row.tax_registration_id,
      });
      if (details === null) return null;
      return { details, etag: row.etag, fetchedAt: row.fetched_at };
    },

    write(scope, entry) {
      const { details } = entry;
      (db.prepare(REPLACE_SQL) as PrepareRun).run(
        scope.tenantId,
        scope.branchId,
        details.revisionId,
        details.branchName,
        details.branchAddress,
        details.taxRegistrationId,
        entry.etag,
        entry.fetchedAt,
      );
    },
  };
}
