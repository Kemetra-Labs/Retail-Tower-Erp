/**
 * OfflineSettingsService — RTV-20: the runtime of `pricing/pricing-offline-settings.yaml` over 0163.
 *
 * Every call is ONE transaction under `runWithTenantContext` (tenant RLS, `isPlatformAdmin: false`);
 * the tenant and the actor are the session's (§II, §XII). A publish checks in the contract's order:
 * the Store (404), then under the tenant's one settings lock the token (409) and the rule between
 * the levels (422), then writes the revision and its audit row together.
 */
import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../../audit";
import { UUID_RE_I } from "../../common/ids";
import { callerStoreScope, inStoreScope, MembershipRepository } from "../../context";
import { PG_POOL } from "../../database";
import { isLiveStore, stockHoldingStoreIds } from "../../stores";
import type { PricingReadInput, PricingWriteInput } from "../pricing-query";
import {
  isLooser,
  resolveOfflineSettings,
  type LatestRevisions,
  type OfflineSettingsRevision,
  type OfflineSettingsValue,
  type ResolvedOfflineSettings,
} from "./offline-settings";
import type { PublishStoreOverride, PublishTenantSettings } from "./offline-settings.dto";
import { activeOverrides, insertRevision, latestRevisions, lockOfflineSettings } from "./offline-settings.repository";

/** The one 404 of this surface, equal to the `RolesGuard` refusal. */
export function settingsNotFound(): NotFoundException {
  return new NotFoundException({ code: "not_found", message: "Not Found" });
}

interface ChangeBody {
  readonly reason: string;
  readonly createdByUserId: string;
  readonly createdAt: string;
}

export interface TenantSettingsBody {
  readonly tenantLevel: ResolvedOfflineSettings;
  readonly latestChange: ChangeBody | null;
  readonly latestRevisionId: string | null;
}

export interface StoreSettingsBody {
  readonly storeId: string;
  readonly effective: ResolvedOfflineSettings;
  readonly tenantLevel: ResolvedOfflineSettings;
  readonly latestChange: (ChangeBody & { readonly kind: "set" | "clear" }) | null;
  readonly latestRevisionId: string | null;
}

@Injectable()
export class OfflineSettingsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  tenantRead(input: PricingReadInput): Promise<TenantSettingsBody> {
    return this.inTenant(input, async (client) => tenantBody(await latestRevisions(client, input.tenantId, null)));
  }

  storeRead(input: PricingReadInput, storeId: string): Promise<StoreSettingsBody> {
    return this.inTenant(input, async (client) => {
      await this.requireStore(client, input, storeId);
      return storeBody(storeId, await latestRevisions(client, input.tenantId, storeId));
    });
  }

  tenantPublish(input: PricingWriteInput, body: PublishTenantSettings): Promise<TenantSettingsBody> {
    return this.inTenant(input, async (client) => {
      await lockOfflineSettings(client, input.tenantId);
      const latest = await latestRevisions(client, input.tenantId, null);
      requireExpected(latest.tenant, body.expectedRevisionId);
      const storeIds = await storesLooserThan(client, input.tenantId, body.value);
      if (storeIds.length > 0) {
        throw new UnprocessableEntityException({
          code: "store_overrides_looser_than_tenant",
          message: "Some Store overrides would be looser than the new settings. Replace or clear them first.",
          details: { storeIds },
        });
      }
      const oldValue = resolveOfflineSettings(latest).tenantLevel.value;
      const tenant = await publish(client, input, { storeId: null, value: body.value, reason: body.reason, previous: latest.tenant, oldValue });
      return tenantBody({ ...latest, tenant });
    });
  }

  storePublish(input: PricingWriteInput, storeId: string, body: PublishStoreOverride): Promise<StoreSettingsBody> {
    return this.inTenant(input, async (client) => {
      await this.requireStore(client, input, storeId);
      await lockOfflineSettings(client, input.tenantId);
      const latest = await latestRevisions(client, input.tenantId, storeId);
      requireExpected(latest.store, body.expectedRevisionId);
      const oldValue = latest.store?.value ?? null;
      const value = body.kind === "set" ? body.value : null;
      if (value === null && oldValue === null) {
        throw refused("override_not_active", "The Store has no active override to clear.");
      }
      if (value !== null && isLooser(value, resolveOfflineSettings(latest).tenantLevel.value)) {
        throw refused("override_looser_than_tenant", "A Store override may not be looser than the tenant's settings.");
      }
      const store = await publish(client, input, { storeId, value, reason: body.reason, previous: latest.store, oldValue });
      return storeBody(storeId, { ...latest, store });
    });
  }

  private inTenant<T>(input: PricingReadInput, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, work);
  }

  /** The Store is in the caller's scope and not deleted (a deactivated one counts: it can come back), or 404. */
  private async requireStore(client: PoolClient, input: PricingReadInput, storeId: string): Promise<void> {
    const scope = await callerStoreScope(client, this.memberships, input);
    if (!inStoreScope(scope, storeId) || !(await isLiveStore(client, input.tenantId, storeId))) throw settingsNotFound();
  }
}

function refused(code: string, message: string): UnprocessableEntityException {
  return new UnprocessableEntityException({ code, message });
}

function requireExpected(latest: OfflineSettingsRevision | null, expected: string | null): void {
  if ((latest?.id ?? null) === expected) return;
  throw new ConflictException({
    code: "pricing_offline_settings_changed_concurrently",
    message: "The settings changed since they were read. Reload and review them before publishing again.",
  });
}

/** The Stores, deleted ones left out, whose active override would be looser than `value`. */
async function storesLooserThan(client: PoolClient, tenantId: string, value: OfflineSettingsValue): Promise<string[]> {
  const looser = (await activeOverrides(client, tenantId)).filter((o) => isLooser(o.value, value));
  if (looser.length === 0) return [];
  const notDeleted = new Set(await stockHoldingStoreIds(client, tenantId));
  return looser.map((o) => o.storeId).filter((id) => notDeleted.has(id));
}

/** Writes the revision and its `pricing.offline_settings.changed` audit row. */
async function publish(
  client: PoolClient,
  input: PricingWriteInput,
  change: {
    readonly storeId: string | null;
    readonly value: OfflineSettingsValue | null;
    readonly reason: string;
    readonly previous: OfflineSettingsRevision | null;
    readonly oldValue: OfflineSettingsValue | null;
  },
): Promise<OfflineSettingsRevision> {
  const { tenantId, actorUserId } = input;
  const { storeId, value, reason } = change;
  const requestId = input.requestId !== null && UUID_RE_I.test(input.requestId) ? input.requestId : null;
  const revision = await insertRevision(client, {
    tenantId,
    storeId,
    value,
    reason,
    supersedesRevisionId: change.previous?.id ?? null,
    createdByUserId: actorUserId,
    correlationId: requestId ?? newId(),
  });
  await insertAuditRowInTransaction(client, {
    tenantId,
    actorUserId,
    storeId,
    action: "pricing.offline_settings.changed",
    targetType: "pricing_offline_policy_revision",
    targetId: revision.id,
    requestId,
    metadata: {
      scope: storeId === null ? "tenant" : "store",
      kind: kindOf(revision),
      revision_id: revision.id,
      old_value: change.oldValue,
      new_value: value,
      reason,
    },
  });
  return revision;
}

function kindOf(revision: OfflineSettingsRevision): "set" | "clear" {
  return revision.value === null ? "clear" : "set";
}

function changeOf(revision: OfflineSettingsRevision): ChangeBody {
  return { reason: revision.reason, createdByUserId: revision.createdByUserId, createdAt: revision.createdAt.toISOString() };
}

function tenantBody(latest: LatestRevisions): TenantSettingsBody {
  return {
    tenantLevel: resolveOfflineSettings(latest).tenantLevel,
    latestChange: latest.tenant && changeOf(latest.tenant),
    latestRevisionId: latest.tenant?.id ?? null,
  };
}

function storeBody(storeId: string, latest: LatestRevisions): StoreSettingsBody {
  return {
    storeId,
    ...resolveOfflineSettings(latest),
    latestChange: latest.store && { kind: kindOf(latest.store), ...changeOf(latest.store) },
    latestRevisionId: latest.store?.id ?? null,
  };
}
