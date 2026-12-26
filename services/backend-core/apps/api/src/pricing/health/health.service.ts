/** RTV-20 B5 — the Pricing Health read of one Store: each till and where it stands. */
import { runWithTenantContext } from "@data-pulse-2/db";
import type { PricingSaleFindingKind } from "@data-pulse-2/db/schema";
import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { PricingAuthorityMissingError } from "../../catalog";
import { decodeOpaque, encodeOpaque, filterDigest, KEY_INSTANT, namesRealInstant } from "../../common/cursor/opaque-cursor";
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
import { DEFAULT_PRE_DELIVERY_WARN_LEAD_MS, deviceHealthStates, type DeviceHealthState } from "./device-health";
import {
  listStorePricingFindings,
  recordedDevices,
  storeActivationStatus,
  storeRevisions,
  type FindingDateFields,
  type StoredPricingFinding,
} from "./health.repository";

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

type PricingSaleLineFindingBody = Omit<StoredPricingFinding, keyof FindingDateFields<Date> | "detectedAtKey"> & FindingDateFields<string>;

export interface StorePricingFindingsPageBody {
  readonly storeId: string;
  readonly findings: PricingSaleLineFindingBody[];
  readonly nextCursor: string | null;
}

export interface ListPricingFindingsInput {
  readonly kind?: PricingSaleFindingKind | undefined;
  readonly deviceId?: string | undefined;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

const FindingsCursorSchema = z
  .object({
    s: z.string().uuid(),
    f: z.string(),
    d: z.string().regex(KEY_INSTANT).refine(namesRealInstant),
    i: z.string().uuid(),
  })
  .strict();

async function assertLiveScopedStore(
  client: PoolClient,
  memberships: MembershipRepository,
  input: PricingReadInput,
  storeId: string,
): Promise<void> {
  const scope = await callerStoreScope(client, memberships, input);
  if (!inStoreScope(scope, storeId) || !(await isLiveStore(client, input.tenantId, storeId))) {
    throw settingsNotFound();
  }
}

@Injectable()
export class PricingHealthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  read(input: PricingReadInput, storeId: string): Promise<StorePricingHealthBody> {
    return runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      await assertLiveScopedStore(client, this.memberships, input, storeId);
      return health(client, input.tenantId, storeId);
      // One snapshot: a publish between these reads would answer about two revisions.
    }, { oneSnapshot: true });
  }

  listFindings(
    input: PricingReadInput,
    storeId: string,
    query: ListPricingFindingsInput,
  ): Promise<StorePricingFindingsPageBody> {
    const digest = filterDigest([query.kind ?? null, query.deviceId ?? null]);
    const invalidCursor = () => new BadRequestException({ code: "validation_error", message: "cursor is invalid." });
    const after =
      query.cursor === undefined
        ? undefined
        : (() => {
            const decoded = decodeOpaque(query.cursor, FindingsCursorSchema, invalidCursor);
            if (decoded.s !== storeId || decoded.f !== digest) throw invalidCursor();
            return { detectedAtKey: decoded.d, id: decoded.i };
          })();
    return runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      await assertLiveScopedStore(client, this.memberships, input, storeId);
      const { rows, hasMore } = await listStorePricingFindings(client, {
        tenantId: input.tenantId,
        storeId,
        kind: query.kind,
        deviceId: query.deviceId,
        limit: query.limit,
        after,
      });
      const last = rows[rows.length - 1];
      return {
        storeId,
        findings: rows.map((row) => ({
          id: row.id,
          storeId: row.storeId,
          saleId: row.saleId,
          saleLineId: row.saleLineId,
          deviceId: row.deviceId,
          productId: row.productId,
          sellUnit: row.sellUnit,
          kind: row.kind,
          pricingRevision: row.pricingRevision,
          criticalRevision: row.criticalRevision,
          incidentUntrustedEpisode: row.incidentUntrustedEpisode,
          soldUnitPrice: row.soldUnitPrice,
          expectedUnitPrice: row.expectedUnitPrice,
          expectedStatus: row.expectedStatus,
          pricedAt: row.pricedAt.toISOString(),
          pricedAtUpper: row.pricedAtUpper.toISOString(),
          saleReceivedAt: row.saleReceivedAt.toISOString(),
          detectedAt: row.detectedAt.toISOString(),
        })),
        nextCursor:
          hasMore && last !== undefined ? encodeOpaque({ s: storeId, f: digest, d: last.detectedAtKey, i: last.id }) : null,
      };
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
  const oldest = Math.min(...tills.map((till) => recorded.get(till.id)!.appliedRevision ?? 0));
  const { value } = resolveOfflineSettings(await latestRevisions(client, tenantId, storeId)).effective;
  // The database clock, which also stamped `last_check_at`.
  const now = await serverNow(client);
  const activation =
    authority === "pricing" && tills.length > 0
      ? await storeActivationStatus(client, tenantId, storeId, oldest, now.getTime(), DEFAULT_PRE_DELIVERY_WARN_LEAD_MS)
      : { inEffectRevision: null, atRiskRevision: null };
  const store = {
    headRevision,
    criticalRevision,
    inEffectRevision: activation.inEffectRevision,
    atRiskRevision: activation.atRiskRevision,
    maxStalenessSeconds: value.maxStalenessSeconds,
    now,
  };
  return {
    storeId,
    authority,
    storeRevision: headRevision,
    generatedAt: now.toISOString(),
    devices: tills.map((till) => {
      const device = recorded.get(till.id)!;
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
