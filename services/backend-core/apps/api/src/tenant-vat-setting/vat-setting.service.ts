/**
 * TenantVatSettingService — RT-1694 slice 2: the runtime of `tenant-vat-setting.openapi.yaml` 1.0.0-draft on the 0156
 * schema. Every call runs in ONE transaction under the session tenant (`runWithTenantContext` on the NOBYPASSRLS
 * domain pool): RLS bounds every statement to that tenant, which comes from the session, never the request (§II, §XII).
 *
 * A publish takes the tenant's advisory lock, checks `expectedRevisionId` (409) and the value (422), then writes the
 * revision and its `tenant_vat_setting.changed` audit row in the same transaction. Carrying the value to the site is
 * the provisioning feed's: a `tenant.provision` request is stamped with the latest revision when it is offered
 * (`provisioning-feed.service.ts`); a change to an existing site is carried by a `tenant.vat.apply` request that the
 * feed's reconcile creates after this transaction commits (`erp-provisioning/vat-apply-reconcile.ts`), only where the
 * deployment switches the kind on. Until then it stays `pending`.
 */
import { Inject, Injectable } from "@nestjs/common";
import { TENANT_VAT_REGISTERED_DEFAULT, runWithTenantContext } from "@data-pulse-2/db";
import { newIdV7 } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { PG_POOL } from "../database";
import { isVatLineTreatmentEnabled } from "../erp-sync";
import { productsWithoutCategory, readLineTreatmentReadiness, type LineTreatmentReadiness } from "./vat-line-readiness";
import { insertVatSettingChangedAudit } from "./vat-setting.audit";
import { decodeVatCursor, encodeVatCursor, toRevisionBody, type RevisionBody } from "./vat-setting.projections";
import {
  insertVatRevision,
  latestVatRevision,
  lockTenantVatSetting,
  readVatSiteFacts,
  vatRevisionPage,
} from "./vat-setting.repository";
import { vatApplyStatus, type VatApply } from "./vat-apply-status";

/**
 * A refusal the contract names: `vat_setting_changed_concurrently` (409), `vat_setting_unchanged` (422) or, while VAT per
 * product is on, `vat_products_without_category` (409, RTV-133).
 */
export class VatSettingRefusedError extends Error {
  constructor(
    readonly code: "vat_setting_changed_concurrently" | "vat_setting_unchanged" | "vat_products_without_category",
    readonly status: 409 | 422,
  ) {
    super(code);
    this.name = "VatSettingRefusedError";
  }
}

export interface TenantVatSettingBody {
  readonly tenantId: string;
  readonly vatRegistered: boolean;
  readonly latestRevisionId: string | null;
  readonly latestRevision: RevisionBody | null;
  readonly apply: VatApply;
  /** RTV-133: only while VAT per product is on. */
  readonly lineTreatment?: LineTreatmentReadiness;
}

export interface RevisionPageBody {
  readonly items: RevisionBody[];
  readonly nextCursor: string | null;
}

export interface PublishInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly expectedRevisionId: string | null;
  readonly vatRegistered: boolean;
  readonly reason: string;
}

/**
 * A new revision id that sorts after the tenant's latest (provisioning-feed.yaml 1.3.0-draft "Revision order and the
 * site fence": the site applies a revision only when it comes after the one it holds). UUIDv7 ids (always v7 here, never the v4 fallback) are time-ordered,
 * so this is the first draw except within the latest's millisecond; the publish holds the tenant's lock.
 */
export function revisionIdAfter(latestId: string | null, draw: () => string = newIdV7): string {
  for (let i = 0; i < 1000; i += 1) {
    const id = draw().toLowerCase();
    if (latestId === null || id > latestId.toLowerCase()) return id;
  }
  throw new Error("revisionIdAfter: no id after the latest revision");
}

/** The setting as the contract returns it, with the site's apply status. */
async function settingBody(client: PoolClient, tenantId: string): Promise<TenantVatSettingBody> {
  const latest = await latestVatRevision(client, tenantId);
  const facts = await readVatSiteFacts(client, tenantId, latest?.id ?? null);
  return {
    tenantId,
    vatRegistered: latest?.vatRegistered ?? TENANT_VAT_REGISTERED_DEFAULT,
    latestRevisionId: latest?.id ?? null,
    latestRevision: latest === null ? null : toRevisionBody(latest),
    apply: vatApplyStatus(facts),
    ...(isVatLineTreatmentEnabled() ? { lineTreatment: await readLineTreatmentReadiness(client, tenantId) } : {}),
  };
}

/** The caller's own tenant context (RLS), never a platform-admin one. */
const ownTenant = (tenantId: string) => ({ tenantId, isPlatformAdmin: false }) as const;

@Injectable()
export class TenantVatSettingService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  read(tenantId: string): Promise<TenantVatSettingBody> {
    return this.inTenant(tenantId, (client) => settingBody(client, tenantId));
  }

  revisions(input: { readonly tenantId: string; readonly cursor: string | null; readonly limit: number }): Promise<RevisionPageBody> {
    const keyset = input.cursor === null ? null : decodeVatCursor(input.tenantId, input.cursor);
    return this.inTenant(input.tenantId, async (client) => {
      const rows = await vatRevisionPage(client, { tenantId: input.tenantId, keyset, limit: input.limit });
      const hasMore = rows.length > input.limit;
      const items = hasMore ? rows.slice(0, input.limit) : rows;
      const tail = hasMore ? items[items.length - 1] : undefined;
      return {
        items: items.map(toRevisionBody),
        nextCursor: tail ? encodeVatCursor(input.tenantId, { createdAtKey: tail.createdAtKey, id: tail.id }) : null,
      };
    });
  }

  publish(input: PublishInput): Promise<TenantVatSettingBody> {
    return this.inTenant(input.tenantId, async (client) => {
      await lockTenantVatSetting(client, input.tenantId);
      const latest = await latestVatRevision(client, input.tenantId);
      if ((latest?.id ?? null) !== input.expectedRevisionId) {
        throw new VatSettingRefusedError("vat_setting_changed_concurrently", 409);
      }
      const current = latest?.vatRegistered ?? TENANT_VAT_REGISTERED_DEFAULT;
      if (current === input.vatRegistered) throw new VatSettingRefusedError("vat_setting_unchanged", 422);
      if (input.vatRegistered && isVatLineTreatmentEnabled()) {
        const missing = await productsWithoutCategory(client, input.tenantId);
        if (missing.undecided + missing.otherRate > 0) {
          throw new VatSettingRefusedError("vat_products_without_category", 409);
        }
      }
      const revision = await insertVatRevision(client, {
        id: revisionIdAfter(latest?.id ?? null),
        tenantId: input.tenantId,
        vatRegistered: input.vatRegistered,
        reason: input.reason,
        createdByUserId: input.actorUserId,
      });
      await insertVatSettingChangedAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        requestId: input.requestId,
        oldValue: current,
        revision,
      });
      return settingBody(client, input.tenantId);
    });
  }

  private inTenant<T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, ownTenant(tenantId), work);
  }
}
