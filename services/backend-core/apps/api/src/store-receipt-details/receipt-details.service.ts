/**
 * StoreReceiptDetailsService — RTV-166: the name, address and tax registration id printed on a store's receipts
 * (`store-receipt-details.openapi.yaml`).
 *
 * Every call runs in ONE transaction under the caller's tenant (`runWithTenantContext`): RLS bounds each statement
 * to the tenant, which comes from the session or the device row, never the request (§II, §XII).
 *
 * Store scope (not in RLS): a Console call first resolves the store in the caller's operator-surface scope and in
 * the tenant, live. Anything else is the same `ReceiptStoreNotFoundError` (→ the non-disclosing 404).
 *
 * A save appends a revision and its `store_receipt_details.changed` audit row in the same transaction.
 */
import { createHash } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../audit";
import { callerStoreScope, inStoreScope, MembershipRepository, type ResolvedContext } from "../context";
import { PG_POOL } from "../database";
import { isLiveStore } from "../stores";
import type { SetReceiptDetailsBody } from "./receipt-details.query";

const DETAILS_CHANGED_ACTION = "store_receipt_details.changed";
const DETAILS_REVISION_TARGET = "store_receipt_detail_revision";

export class ReceiptStoreNotFoundError extends Error {
  constructor() {
    super("store not found");
    this.name = "ReceiptStoreNotFoundError";
  }
}

export class ConcurrentReceiptDetailsChangeError extends Error {
  constructor() {
    super("store_receipt_details_changed_concurrently");
    this.name = "ConcurrentReceiptDetailsChangeError";
  }
}

interface ReceiptDetails {
  readonly revisionId: string;
  readonly branchName: string;
  readonly branchAddress: string;
  readonly taxRegistrationId: string;
}

export interface DeviceReceiptDetailsBody {
  readonly details: ReceiptDetails | null;
}

export interface StoreReceiptDetailsBody {
  readonly storeId: string;
  readonly current: (ReceiptDetails & { readonly updatedAt: string; readonly updatedByUserId: string }) | null;
}

export interface ConsoleInput {
  readonly tenantId: string;
  readonly context: ResolvedContext;
}

export interface SaveInput extends ConsoleInput {
  readonly actorUserId: string;
  readonly requestId: string | null;
}

interface RevisionRow {
  id: string;
  revision_number: number;
  branch_name: string;
  branch_address: string;
  tax_registration_id: string;
  created_by_user_id: string;
  created_at: Date;
}

/** The strong ETag of the device read: the SHA-256 of the body (its keys are built in a fixed order). */
export function receiptDetailsEtag(body: DeviceReceiptDetailsBody): string {
  return `"${createHash("sha256").update(JSON.stringify(body), "utf8").digest("hex")}"`;
}

function details(row: RevisionRow): ReceiptDetails {
  return {
    revisionId: row.id,
    branchName: row.branch_name,
    branchAddress: row.branch_address,
    taxRegistrationId: row.tax_registration_id,
  };
}

function storeBody(storeId: string, row: RevisionRow | null): StoreReceiptDetailsBody {
  return {
    storeId,
    current:
      row === null
        ? null
        : { ...details(row), updatedAt: row.created_at.toISOString(), updatedByUserId: row.created_by_user_id },
  };
}

/** The values as the audit row records them; null = never saved. */
function auditValue(row: RevisionRow | null) {
  return row === null
    ? null
    : { branch_name: row.branch_name, branch_address: row.branch_address, tax_registration_id: row.tax_registration_id };
}

@Injectable()
export class StoreReceiptDetailsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  /** `posGetStoreReceiptDetails`: the device's own store. */
  deviceRead(scope: { readonly tenantId: string; readonly storeId: string }): Promise<DeviceReceiptDetailsBody> {
    return this.inTenant(scope.tenantId, async (client) => {
      const row = await latest(client, scope.tenantId, scope.storeId);
      return { details: row === null ? null : details(row) };
    });
  }

  storeRead(input: ConsoleInput, storeId: string): Promise<StoreReceiptDetailsBody> {
    return this.inTenant(input.tenantId, async (client) => {
      await this.requireStore(client, input, storeId);
      return storeBody(storeId, await latest(client, input.tenantId, storeId));
    });
  }

  save(input: SaveInput, storeId: string, body: SetReceiptDetailsBody): Promise<StoreReceiptDetailsBody> {
    return this.inTenant(input.tenantId, async (client) => {
      await this.requireStore(client, input, storeId);
      // One save per store at a time, so the expected revision is decided against what is really latest.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `store_receipt_details:${storeId}`,
      ]);
      const current = await latest(client, input.tenantId, storeId);
      if ((current?.id ?? null) !== body.expectedRevisionId) throw new ConcurrentReceiptDetailsChangeError();
      if (
        current !== null &&
        current.branch_name === body.branchName &&
        current.branch_address === body.branchAddress &&
        current.tax_registration_id === body.taxRegistrationId
      ) {
        return storeBody(storeId, current);
      }
      const saved = await client.query<RevisionRow>(
        `INSERT INTO store_receipt_detail_revisions
           (id, tenant_id, store_id, revision_number, branch_name, branch_address, tax_registration_id,
            created_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, revision_number, branch_name, branch_address, tax_registration_id, created_by_user_id,
                   created_at`,
        [
          newId(),
          input.tenantId,
          storeId,
          (current?.revision_number ?? 0) + 1,
          body.branchName,
          body.branchAddress,
          body.taxRegistrationId,
          input.actorUserId,
        ],
      );
      const row = saved.rows[0]!;
      await insertAuditRowInTransaction(client, {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        storeId,
        action: DETAILS_CHANGED_ACTION,
        targetType: DETAILS_REVISION_TARGET,
        targetId: row.id,
        requestId: input.requestId,
        metadata: { revision_id: row.id, old_value: auditValue(current), new_value: auditValue(row) },
      });
      return storeBody(storeId, row);
    });
  }

  private readonly inTenant = <T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> =>
    runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, work);

  /** The store in the caller's operator-surface scope, live, in the session tenant; else 404. */
  private async requireStore(client: PoolClient, input: ConsoleInput, storeId: string): Promise<void> {
    const scope = await callerStoreScope(client, this.memberships, input);
    const visible = inStoreScope(scope, storeId) && (await isLiveStore(client, input.tenantId, storeId));
    if (!visible) throw new ReceiptStoreNotFoundError();
  }
}

async function latest(client: PoolClient, tenantId: string, storeId: string): Promise<RevisionRow | null> {
  const found = await client.query<RevisionRow>(
    `SELECT id, revision_number, branch_name, branch_address, tax_registration_id, created_by_user_id, created_at
       FROM store_receipt_detail_revisions
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid
      ORDER BY revision_number DESC
      LIMIT 1`,
    [tenantId, storeId],
  );
  return found.rows[0] ?? null;
}
