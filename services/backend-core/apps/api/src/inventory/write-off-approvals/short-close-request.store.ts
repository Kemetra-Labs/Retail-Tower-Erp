/** The transfer behind a request to close it short: Jira RTV-46. Raw SQL on the caller's tenant client (RLS). */
import type { PoolClient } from 'pg';

import { LIVE_SQL } from './write-off-request.store';

/** Contract `WriteOffRequestShortClose`. */
export interface ShortCloseDetails {
  readonly transferId: string;
  readonly sourceStoreId: string;
  readonly destinationStoreId: string;
  readonly reason: string;
  /** Never the one who approves. */
  readonly dispatchedBy: string;
  readonly dispatchedAt: string;
  /** Whoever received a part of the transfer, so the approver knows. */
  readonly receivedBy: readonly string[];
}

export async function insertShortCloseRequest(
  client: PoolClient,
  request: { readonly requestId: string; readonly tenantId: string; readonly storeId: string; readonly transferId: string },
): Promise<void> {
  await client.query(
    `INSERT INTO transfer_short_close_requests (request_id, tenant_id, store_id, transfer_id) VALUES ($1, $2, $3, $4)`,
    [request.requestId, request.tenantId, request.storeId, request.transferId],
  );
}

/** The request that still waits to close this transfer short; the caller holds the transfer's row lock. */
export async function liveShortCloseRequest(client: PoolClient, transferId: string): Promise<string | undefined> {
  const r = await client.query<{ id: string }>(
    `SELECT r.id::text AS id
       FROM transfer_short_close_requests s JOIN write_off_requests r ON r.id = s.request_id
      WHERE s.transfer_id = $1 AND r.state = 'pending' AND ${LIVE_SQL}`,
    [transferId],
  );
  return r.rows[0]?.id;
}

export async function transferOfRequest(client: PoolClient, requestId: string): Promise<string> {
  const r = await client.query<{ transferId: string }>(
    `SELECT transfer_id::text AS "transferId" FROM transfer_short_close_requests WHERE request_id = $1`,
    [requestId],
  );
  const transferId = r.rows[0]?.transferId;
  if (transferId === undefined) throw new Error('short close request: the request names no transfer');
  return transferId;
}

/** The transfer, the reason and the people of each short close request, by request id. */
export async function shortCloseDetails(
  client: PoolClient,
  requestIds: readonly string[],
): Promise<ReadonlyMap<string, ShortCloseDetails>> {
  if (requestIds.length === 0) return new Map();
  const r = await client.query<Omit<ShortCloseDetails, 'dispatchedAt'> & { requestId: string; dispatchedAt: Date }>(
    `SELECT s.request_id::text AS "requestId", t.id::text AS "transferId", t.source_store_id::text AS "sourceStoreId",
            t.destination_store_id::text AS "destinationStoreId",
            (SELECT l.reason FROM write_off_request_lines l WHERE l.request_id = s.request_id ORDER BY l.line_no LIMIT 1) AS reason,
            t.dispatched_by::text AS "dispatchedBy", t.dispatched_at AS "dispatchedAt",
            ARRAY(SELECT DISTINCT p.received_by::text FROM shipment_transfer_receipts p
                   WHERE p.transfer_id = t.id ORDER BY 1) AS "receivedBy"
       FROM transfer_short_close_requests s JOIN shipment_transfers t ON t.id = s.transfer_id
      WHERE s.request_id = ANY($1::uuid[])`,
    [requestIds],
  );
  return new Map(r.rows.map(({ requestId, dispatchedAt, ...row }) => [requestId, { ...row, dispatchedAt: dispatchedAt.toISOString() }]));
}
