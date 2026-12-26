/** RTV-20 B5 — the Pricing Health read of one Store: each till and where it stands. */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { PricingAuthorityMissingError } from "../../catalog";
import { callerStoreScope, inStoreScope, MembershipRepository } from "../../context";
import { PG_POOL } from "../../database";
import { storeTills } from "../../devices";
import { isLiveStore } from "../../stores";
import { resolveOfflineSettings } from "../offline-settings/offline-settings";
import { latestRevisions } from "../offline-settings/offline-settings.repository";
import { settingsNotFound } from "../offline-settings/offline-settings.service";
import { serverNow } from "../pos-stream/pos-pricing.repository";
import { tenantAuthority } from "../pricing-authority";
import type { PricingReadInput } from "../pricing-query";
import { deviceHealthStates, type DeviceHealthState } from "./device-health";
import { recordedDevices, revisionInEffect, storeRevisions, type RecordedDevice } from "./health.repository";

interface DeviceHealthBody {
  readonly deviceId: string;
  readonly label: string | null;
  readonly states: DeviceHealthState[];
  readonly lastCheckAt: string | null;
  readonly appliedRevision: number | null;
  readonly appliedAt: string | null;
  readonly failureCode: string | null;
}

export interface StorePricingHealthBody {
  readonly storeId: string;
  readonly authority: string;
  readonly storeRevision: number | null;
  readonly generatedAt: string;
  readonly devices: DeviceHealthBody[];
}

const NEVER_HEARD: RecordedDevice = {
  receivedRevision: null,
  appliedRevision: null,
  appliedAt: null,
  failedRevision: null,
  failureCode: null,
  clockState: null,
  lastCheckAt: null,
  rolledBackRecently: false,
};

@Injectable()
export class PricingHealthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  read(input: PricingReadInput, storeId: string): Promise<StorePricingHealthBody> {
    return runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      const scope = await callerStoreScope(client, this.memberships, input);
      if (!inStoreScope(scope, storeId) || !(await isLiveStore(client, input.tenantId, storeId))) {
        throw settingsNotFound();
      }
      return health(client, input.tenantId, storeId);
    });
  }
}

/** A tenant that is not on `pricing` sells legacy prices, so its tills have no pricing state to judge. */
async function health(client: PoolClient, tenantId: string, storeId: string): Promise<StorePricingHealthBody> {
  const authority = await tenantAuthority(client, tenantId);
  if (authority === null) throw new PricingAuthorityMissingError();
  const { headRevision, criticalRevision } = await storeRevisions(client, tenantId, storeId);
  const tills = await storeTills(client, tenantId, storeId);
  const recorded = await recordedDevices(client, tenantId, tills.map((till) => till.id));
  // Only a tenant on `pricing` is judged. The oldest applied revision of its tills bounds what is read.
  const oldest = Math.min(...tills.map((till) => recorded.get(till.id)?.appliedRevision ?? 0));
  const { value } = resolveOfflineSettings(await latestRevisions(client, tenantId, storeId)).effective;
  // The database clock, which also stamped `last_check_at`.
  const now = await serverNow(client);
  const inEffectRevision =
    authority === "pricing" && tills.length > 0 ? await revisionInEffect(client, tenantId, storeId, oldest, now.getTime()) : null;
  const store = { headRevision, criticalRevision, inEffectRevision, maxStalenessSeconds: value.maxStalenessSeconds, now };
  return {
    storeId,
    authority,
    storeRevision: headRevision,
    generatedAt: now.toISOString(),
    devices: tills.map((till) => {
      const device = recorded.get(till.id) ?? NEVER_HEARD;
      return {
        deviceId: till.id,
        label: till.label,
        states: authority === "pricing" ? deviceHealthStates(device, store) : [],
        lastCheckAt: device.lastCheckAt?.toISOString() ?? null,
        appliedRevision: device.appliedRevision,
        appliedAt: device.appliedAt?.toISOString() ?? null,
        failureCode: device.failureCode,
      };
    }),
  };
}
