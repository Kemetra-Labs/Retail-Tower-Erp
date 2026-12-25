/**
 * ErpnextSupplierBalanceService — RTV-42, the Backend-Core side of
 * `erpnext-connector/supplier-balance-feed.yaml` 1.3.0-draft. Backend-Core makes no outbound call (§IX): the Connector
 * pulls the wanted reading and reports it once.
 *
 *   - `pull`: the tenant's open, unexpired request, or none; the first pull is recorded.
 *     It always asks for the books (RTV-87, RTV-92) and the opening documents (RTV-90) too; a Connector that does not know
 *     them leaves them out.
 *   - `report`: closes the request. A completed reading replaces the one in use, whole, unless that one has a newer
 *     request (`applied: false`). A failure keeps the reading in use. An expired request still accepts its report.
 *
 * Reports of one tenant run one at a time (an advisory lock), so two of them cannot both decide to be the newest.
 * Idempotency: the interceptor replays the same key and body; when its claim lapsed before the answer was saved, the
 * stored hash of the report lets this service give the same answer again. Any other report of a closed request is 409.
 * Tenant scope is the connector principal's only (§XII); RLS scopes every read and write.
 */
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { canonicalJson } from "../../common/hashing/canonical-json";
import { PG_POOL } from "../../database";
import { OPENING_SOURCE_SYSTEM } from "../books-cutover/books-cutover.store";
import type { CompletedSupplierBalanceReport, SupplierBalanceReport } from "./dto/supplier-balance.dto";

/** Contract `SupplierBalanceRequest`. */
export interface SupplierBalanceRequestWire {
  readonly requestRef: string;
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly currencyCode: string;
  readonly maxRows: number;
  readonly includeBooks: true;
  readonly includeBooksChecks: true;
  readonly openingSourceSystem: string;
}

/** Contract `RecordedSupplierBalanceReport`. */
export interface RecordedSupplierBalanceReport {
  readonly requestRef: string;
  readonly outcome: "completed" | "failed";
  readonly applied: boolean;
  readonly recordedAt: string;
}

export class SupplierBalanceNotFoundError extends Error {}
export class SupplierBalanceSettledError extends Error {}
export class SupplierBalanceValidationError extends Error {}

interface RequestRow {
  readonly status: "open" | "expired" | "completed" | "failed";
  readonly currency_code: string;
  readonly max_rows: number;
  readonly report_hash: string | null;
  readonly applied: boolean | null;
  readonly reported_at: Date | null;
}

const closed = (status: RequestRow["status"]): status is "completed" | "failed" => status === "completed" || status === "failed";

@Injectable()
export class ErpnextSupplierBalanceService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  pull(tenantId: string): Promise<SupplierBalanceRequestWire[]> {
    return this.run(tenantId, async (client) => {
      const r = await client.query<{ id: string; requested_at: Date; expires_at: Date; currency_code: string; max_rows: number }>(
        `UPDATE erpnext_supplier_balance_requests SET pulled_at = COALESCE(pulled_at, now())
          WHERE status = 'open' AND expires_at > now()
          RETURNING id::text AS id, requested_at, expires_at, currency_code, max_rows`,
      );
      return r.rows.map((x) => ({
        requestRef: x.id,
        requestedAt: x.requested_at.toISOString(),
        expiresAt: x.expires_at.toISOString(),
        currencyCode: x.currency_code,
        maxRows: x.max_rows,
        includeBooks: true,
        includeBooksChecks: true,
        openingSourceSystem: OPENING_SOURCE_SYSTEM,
      }));
    });
  }

  report(
    tenantId: string,
    requestRef: string,
    body: SupplierBalanceReport,
  ): Promise<{ readonly replayed: boolean; readonly view: RecordedSupplierBalanceReport }> {
    const hash = createHash("sha256").update(canonicalJson(body)).digest("hex");
    return this.run(tenantId, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('erpnext-supplier-balance:' || $1::text, 0))`, [tenantId]);
      const found = await client.query<RequestRow>(
        `SELECT status, currency_code, max_rows, report_hash, applied, reported_at
           FROM erpnext_supplier_balance_requests WHERE id = $1 FOR UPDATE`,
        [requestRef],
      );
      const request = found.rows[0];
      if (request === undefined) throw new SupplierBalanceNotFoundError();
      if (closed(request.status)) {
        if (request.report_hash !== hash) throw new SupplierBalanceSettledError();
        return { replayed: true, view: viewOf(requestRef, request.status, request.applied!, request.reported_at!) };
      }
      const applied = body.outcome === "completed" && (await this.applyReading(client, tenantId, requestRef, request, body));
      const r = await client.query<{ reported_at: Date }>(
        `UPDATE erpnext_supplier_balance_requests
            SET status = $2, reported_at = now(), observed_at = $3::timestamptz, failure_code = $4, report_hash = $5,
                applied = $6, is_current = $6, books_history = $7, books_fiscal_years = $8::jsonb,
                opening_documents = $9::jsonb, books_immutable_ledger = $10, books_empty_check = $11
          WHERE id = $1
          RETURNING reported_at`,
        [
          requestRef,
          body.outcome,
          body.outcome === "completed" ? body.readAt : body.observedAt,
          body.outcome === "failed" ? body.failureCode : null,
          hash,
          applied,
          body.books?.history ?? null,
          body.books === undefined ? null : JSON.stringify(body.books.fiscalYears),
          body.openingDocuments === undefined ? null : JSON.stringify(body.openingDocuments),
          body.books?.immutableLedger ?? null,
          body.books?.emptyBooksCheck ?? null,
        ],
      );
      return { replayed: false, view: viewOf(requestRef, body.outcome, applied, r.rows[0]!.reported_at) };
    });
  }

  /** Replace the tenant's reading by this one, unless the one in use has a newer request. True when replaced. */
  private async applyReading(
    client: PoolClient,
    tenantId: string,
    requestRef: string,
    request: RequestRow,
    body: CompletedSupplierBalanceReport,
  ): Promise<boolean> {
    if (body.currencyCode !== request.currency_code) {
      throw new SupplierBalanceValidationError("currencyCode is not the currency of the request.");
    }
    if (body.openDocuments.length + body.cancelledDocuments.length + body.suppliers.length > request.max_rows) {
      throw new SupplierBalanceValidationError("The reading holds more rows than maxRows.");
    }
    const newer = await client.query(
      `SELECT 1 FROM erpnext_supplier_balance_requests c, erpnext_supplier_balance_requests mine
        WHERE c.is_current AND mine.id = $1 AND c.requested_at > mine.requested_at`,
      [requestRef],
    );
    if ((newer.rowCount ?? 0) > 0) return false;

    await client.query(`DELETE FROM erpnext_supplier_balance_documents WHERE tenant_id = $1`, [tenantId]);
    await client.query(`DELETE FROM erpnext_supplier_balance_totals WHERE tenant_id = $1`, [tenantId]);
    await client.query(`UPDATE erpnext_supplier_balance_requests SET is_current = false WHERE tenant_id = $1 AND is_current`, [tenantId]);
    const documents = [
      ...body.openDocuments,
      ...body.cancelledDocuments.map((d) => ({ ...d, outstandingAmount: null })),
    ];
    await client.query(
      `INSERT INTO erpnext_supplier_balance_documents
         (tenant_id, request_id, document_name, source_system, document_kind, document_id, cancelled, outstanding_amount)
       SELECT $1, $2, d.name, d.source, d.kind, d.id, d.amount IS NULL, d.amount
         FROM unnest($3::text[], $4::text[], $5::text[], $6::uuid[], $7::numeric[]) AS d(name, source, kind, id, amount)`,
      [
        tenantId,
        requestRef,
        documents.map((d) => d.documentName),
        documents.map((d) => d.sourceSystem),
        documents.map((d) => d.externalId.split(":")[0]),
        documents.map((d) => d.externalId.split(":")[1]),
        documents.map((d) => d.outstandingAmount),
      ],
    );
    await client.query(
      `INSERT INTO erpnext_supplier_balance_totals (tenant_id, request_id, supplier_ref, ledger_balance)
       SELECT $1, $2, s.ref, s.balance FROM unnest($3::uuid[], $4::numeric[]) AS s(ref, balance)`,
      [tenantId, requestRef, body.suppliers.map((s) => s.supplierRef), body.suppliers.map((s) => s.ledgerBalance)],
    );
    return true;
  }

  private run<T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, work);
  }
}

const viewOf = (
  requestRef: string,
  outcome: "completed" | "failed",
  applied: boolean,
  recordedAt: Date,
): RecordedSupplierBalanceReport => ({ requestRef, outcome, applied, recordedAt: recordedAt.toISOString() });
