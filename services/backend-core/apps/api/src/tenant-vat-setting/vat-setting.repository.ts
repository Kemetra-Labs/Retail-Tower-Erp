/**
 * RT-1694: the reader and writer of `tenant_vat_setting_revisions` (0156) and the reads of a tenant's provisioning
 * facts that decide the apply status. Every call runs inside the caller's tenant transaction
 * (`runWithTenantContext`, NOBYPASSRLS): RLS bounds every statement to the session tenant.
 */
import { Injectable } from "@nestjs/common";
import type { PoolClient } from "pg";

import { TENANT_VAT_REGISTERED_DEFAULT } from "@data-pulse-2/db";

import { hasAdoptedProvisionerRegistration } from "../connector";
import {
  readProvisionedSite,
  readVatCarriers,
  type TenantLatestRevision,
  type TenantVatSource,
  type TenantVatValue,
} from "../erp-provisioning";
import type { VatSiteFacts } from "./vat-apply-status";


export interface StoredVatRevision {
  readonly id: string;
  readonly tenantId: string;
  readonly vatRegistered: boolean;
  readonly reason: string;
  readonly createdByUserId: string;
  readonly createdAt: Date;
  /** `created_at` as UTC text with microseconds: the keyset position (a JS Date keeps only milliseconds). */
  readonly createdAtKey: string;
}

export interface RevisionKeyset {
  readonly createdAtKey: string;
  readonly id: string;
}

interface RevisionDbRow {
  id: string;
  tenant_id: string;
  vat_registered: boolean;
  reason: string;
  created_by_user_id: string;
  created_at: Date;
  created_at_key: string;
}

const COLUMNS = `id, tenant_id, vat_registered, reason, created_by_user_id, created_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_key`;

function toRevision(r: RevisionDbRow): StoredVatRevision {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    vatRegistered: r.vat_registered,
    reason: r.reason,
    createdByUserId: r.created_by_user_id,
    createdAt: r.created_at,
    createdAtKey: r.created_at_key,
  };
}

/** Serialises the publishes of one tenant (a transaction-scoped advisory lock: no table lock, no extra grant). */
export async function lockTenantVatSetting(client: Pick<PoolClient, "query">, tenantId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`tenant_vat_setting:${tenantId}`]);
}

export async function latestVatRevision(client: Pick<PoolClient, "query">, tenantId: string): Promise<StoredVatRevision | null> {
  const r = await client.query<RevisionDbRow>(
    `SELECT ${COLUMNS} FROM tenant_vat_setting_revisions
      WHERE tenant_id = $1::uuid
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [tenantId],
  );
  return r.rows[0] ? toRevision(r.rows[0]) : null;
}

/** One page newest first, `limit + 1` rows so the caller knows whether another page exists. */
export async function vatRevisionPage(
  client: PoolClient,
  input: { readonly tenantId: string; readonly keyset: RevisionKeyset | null; readonly limit: number },
): Promise<StoredVatRevision[]> {
  const r = await client.query<RevisionDbRow>(
    `SELECT ${COLUMNS} FROM tenant_vat_setting_revisions
      WHERE tenant_id = $1::uuid
        AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
      ORDER BY created_at DESC, id DESC
      LIMIT $4`,
    [input.tenantId, input.keyset?.createdAtKey ?? null, input.keyset?.id ?? null, input.limit + 1],
  );
  return r.rows.map(toRevision);
}

export interface NewVatRevision {
  readonly id: string;
  readonly tenantId: string;
  readonly vatRegistered: boolean;
  readonly reason: string;
  readonly createdByUserId: string;
}

/**
 * Appends a revision. `created_at` is the transaction's `now()`, but never earlier than the latest revision's, so the
 * (created_at, id) order is the publish order even if two publishes share a transaction start time.
 */
export async function insertVatRevision(client: PoolClient, revision: NewVatRevision): Promise<StoredVatRevision> {
  const r = await client.query<RevisionDbRow>(
    `INSERT INTO tenant_vat_setting_revisions (id, tenant_id, vat_registered, reason, created_by_user_id, created_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid,
             GREATEST(now(), COALESCE((SELECT max(created_at) FROM tenant_vat_setting_revisions WHERE tenant_id = $2::uuid), now())))
     RETURNING ${COLUMNS}`,
    [revision.id, revision.tenantId, revision.vatRegistered, revision.reason, revision.createdByUserId],
  );
  return toRevision(r.rows[0]!);
}

/**
 * The apply-status facts, through the owning modules' ports (RT-1453): the site is provisioned when a
 * `tenant.provision` succeeded or the provisioner adopted the site's registration (RT-1557); carriers are the
 * requests that carried the latest revision.
 */
export async function readVatSiteFacts(
  client: PoolClient,
  tenantId: string,
  latestRevisionId: string | null,
): Promise<VatSiteFacts> {
  const site = await readProvisionedSite(client, tenantId);
  const adopted = await hasAdoptedProvisionerRegistration(client, tenantId);
  const carriers = latestRevisionId === null ? [] : await readVatCarriers(client, tenantId, latestRevisionId);
  return {
    provisioned: site.provisioned || adopted,
    provisionedAt: site.provisionedAt,
    latestRevisionId,
    carriers,
  };
}

/** `TENANT_VAT_SOURCE` (erp-provisioning's inverted port): the tenant's value as a `tenant.provision` carries it. */
@Injectable()
export class TenantVatSourceAdapter implements TenantVatSource {
  async latest(client: Pick<PoolClient, "query">, tenantId: string): Promise<TenantVatValue> {
    const latest = await latestVatRevision(client, tenantId);
    return latest === null
      ? { vatRegistered: TENANT_VAT_REGISTERED_DEFAULT, revisionId: null }
      : { vatRegistered: latest.vatRegistered, revisionId: latest.id };
  }

  lock(client: Pick<PoolClient, "query">, tenantId: string): Promise<void> {
    return lockTenantVatSetting(client, tenantId);
  }

  async latestPerTenant(client: Pick<PoolClient, "query">): Promise<TenantLatestRevision[]> {
    const r = await client.query<{ tenant_id: string; id: string; vat_registered: boolean }>(
      `SELECT DISTINCT ON (tenant_id) tenant_id, id, vat_registered FROM tenant_vat_setting_revisions
        ORDER BY tenant_id, created_at DESC, id DESC`,
    );
    return r.rows.map((x) => ({ tenantId: x.tenant_id, revisionId: x.id, vatRegistered: x.vat_registered }));
  }
}
