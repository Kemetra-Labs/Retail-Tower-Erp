/**
 * The once-only insert of a non-sale posting intent into `erpnext_posting_status`, shared by the transfer and purchase
 * ports. `kindsSql` is the exact `IN (...)` list of the partial unique index on (tenant_id, external_id) for those kinds,
 * a code constant (never caller input). A replay finds the existing row by the same key.
 */
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

export interface PostingIntentInsert {
  readonly tenantId: string;
  readonly storeId: string | null;
  readonly kind: string;
  readonly sourceRefId: string;
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
}

export async function insertPostingIntentOnce(
  client: Pick<PoolClient, "query">,
  kindsSql: string,
  label: string,
  input: PostingIntentInsert,
): Promise<{ readonly id: string; readonly fresh: boolean }> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
     VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, 'pending')
     ON CONFLICT (tenant_id, external_id) WHERE kind IN ${kindsSql} DO NOTHING
     RETURNING id`,
    [newId(), input.tenantId, input.storeId, input.kind, input.sourceRefId, input.sourceSystem, input.externalId, input.payloadHash],
  );
  if (inserted.rows[0]) return { id: inserted.rows[0].id, fresh: true };
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM erpnext_posting_status WHERE tenant_id = $1 AND external_id = $2 AND kind IN ${kindsSql}`,
    [input.tenantId, input.externalId],
  );
  const found = existing.rows[0]?.id;
  if (!found) throw new Error(`${label}: the intent neither inserted nor exists`);
  return { id: found, fresh: false };
}
