/**
 * RT-1463 — the ERP posting side's implementation of the sales inverted port `SALE_ERP_PORT`
 * (`catalog/sales/sale-erp.port.ts`): the posting state of a sale or of its reversal, and whether a tracking identity
 * has an ERPNext edge map, read on the caller's client. Each read is the right side of a former sales LEFT JOIN or
 * `EXISTS`, with the same predicates.
 */
import type { SaleErpPort, SalePostingState } from "../../sales";

export const saleErpAdapter: SaleErpPort = {
  async postingStatesBySource(client, tenantId, kind, sourceRefIds) {
    if (sourceRefIds.length === 0) return new Map<string, SalePostingState>();
    const r = await client.query<{ source_ref_id: string; status: string; document_ref: string | null; closed_reason: string | null }>(
      `SELECT p.source_ref_id::text AS source_ref_id, p.status, p.document_ref, p.closed_reason
         FROM erpnext_posting_status p
        WHERE p.tenant_id = $1 AND p.kind = $2 AND p.source_ref_id = ANY($3::uuid[])`,
      [tenantId, kind, [...sourceRefIds]],
    );
    return new Map(
      r.rows.map((x) => [x.source_ref_id, { status: x.status, documentRef: x.document_ref, closed: x.closed_reason !== null }] as const),
    );
  },

  async identitiesWithEdgeMap(client, tenantId, identityIds) {
    if (identityIds.length === 0) return new Set<string>();
    const r = await client.query<{ id: string }>(
      `SELECT DISTINCT m.tracking_identity_id::text AS id
         FROM erpnext_tracking_map m
        WHERE m.tenant_id = $1 AND m.tracking_identity_id = ANY($2::uuid[])`,
      [tenantId, [...identityIds]],
    );
    return new Set(r.rows.map((x) => x.id));
  },
};
