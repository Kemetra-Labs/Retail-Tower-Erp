/**
 * PosPricingService — RTV-20 B3: the four operations of `pricing/pos-pricing.yaml`.
 *
 * Authority: this only reports it. Every tenant is on `legacy` until a cutover (spec 044 §6), and
 * `cutover_in_progress` is served as `legacy`. A missing or unknown authority fails closed (500).
 *
 * The manifest and the snapshot's last page carry the projection's hash, which can take a while to
 * build for a new revision. No request holds a connection meanwhile (see `ProjectionSummaries`):
 * a transaction that finds no built summary ends, the build is awaited, and the request reads
 * everything again, so the answer and its `serverTime` describe the same moment.
 */
import { emit as emitOutboxEvent, OUTBOX_EVENT_TYPES, runWithTenantContext } from "@data-pulse-2/db";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { PricingAuthorityMissingError } from "../../catalog";
import { decodeOpaque, encodeOpaque } from "../../common/cursor/opaque-cursor";
import { PG_POOL } from "../../database";
import { resolveOfflineSettings, type OfflineSettingsValue, type ResolvedOfflineSettings } from "../offline-settings/offline-settings";
import { latestRevisions } from "../offline-settings/offline-settings.repository";
import { tenantAuthority } from "../pricing-authority";
import { foldAck } from "./device-state";
import { appliedRevisionOf, manifestTag, type ServedAuthority } from "./manifest-tag";
import { DEFAULT_PAGE_ENTRIES, type ClockIncidentReport, type PricingAck, type SnapshotQuery } from "./pos-pricing.dto";
import {
  hasUrgentRevision,
  insertIncidents,
  lockDeviceState,
  recordCheck,
  serverNow,
  storeHadRevision,
  storeHead,
  writeDeviceState,
  type DeviceScope,
  type StoreHead,
} from "./pos-pricing.repository";
import { TIME_BASIS_EPOCH, type ProjectionEntry } from "./projection";
import { ProjectionSummaries } from "./projection-summaries";
import { projectKeys, type PriceKey, type ProjectionKey } from "./projection.repository";

/** The settings in effect for the Store, flat as the manifest carries them. */
type Freshness = OfflineSettingsValue & Omit<ResolvedOfflineSettings, "value">;

export interface ManifestBody {
  readonly authority: ServedAuthority;
  readonly storeRevision: number | null;
  readonly timeBasisEpoch: number;
  readonly serverTime: string;
  readonly contentHash: string | null;
  readonly entryCount: number;
  readonly urgent: boolean;
  readonly freshness: Freshness;
}

export interface ManifestAnswer {
  readonly etag: string;
  readonly serverTime: string;
  /** Null: `304`, the applied pair and its settings are current. */
  readonly body: ManifestBody | null;
}

export interface SnapshotBody {
  readonly storeRevision: number;
  readonly timeBasisEpoch: number;
  readonly serverTime: string;
  readonly entries: readonly ProjectionEntry[];
  readonly nextPageToken: string | null;
  readonly entryCount?: number;
  readonly contentHash?: string;
}

/** A projection whose summary must be built before the request can be answered. */
class SummaryNeeded {
  constructor(readonly key: ProjectionKey) {}
}

/** Each attempt can meet a newer revision; that many in a row is not a normal publish rate. */
const MAX_ATTEMPTS = 5;

const PageTokenSchema = z
  .object({ s: z.string(), r: z.number(), e: z.number(), p: z.string().uuid(), u: z.string() })
  .strict();

/** Where the page starts, or `400` when the token is not one this Store was given for this pair. */
function pageStart(token: string | undefined, storeId: string, revision: number): PriceKey | null {
  if (token === undefined) return null;
  const invalid = (): Error => new BadRequestException({ code: "validation_error", message: "page_token is not valid for this revision." });
  const t = decodeOpaque(token, PageTokenSchema, invalid);
  if (t.s !== storeId || t.r !== revision || t.e !== TIME_BASIS_EPOCH) throw invalid();
  return { productId: t.p, sellUnit: t.u };
}

async function servedAuthority(client: PoolClient, tenantId: string): Promise<ServedAuthority> {
  const authority = await tenantAuthority(client, tenantId);
  if (authority === "pricing") return "pricing";
  if (authority === "legacy" || authority === "cutover_in_progress") return "legacy";
  throw new PricingAuthorityMissingError();
}

/** The device's Store, or the non-disclosing 404 when it is deleted. A suspended Store is still served. */
async function requireHead(client: PoolClient, scope: DeviceScope): Promise<StoreHead> {
  const head = await storeHead(client, scope);
  if (head === null) throw new NotFoundException({ code: "not_found", message: "Not Found" });
  return head;
}

/** The device's live Store, which had this pair: else the same 404. */
async function requirePair(client: PoolClient, scope: DeviceScope, revision: number, epoch: number): Promise<StoreHead> {
  const head = await requireHead(client, scope);
  if (epoch !== TIME_BASIS_EPOCH || !(await storeHadRevision(client, scope, revision))) {
    throw new NotFoundException({ code: "not_found", message: "Not Found" });
  }
  return head;
}

function projectionKey(scope: DeviceScope, timezone: string, current: NonNullable<StoreHead["current"]>): ProjectionKey {
  return {
    tenantId: scope.tenantId,
    storeId: scope.storeId,
    timezone,
    revision: current.revision,
    floorMs: current.publishedAt.getTime(),
  };
}

@Injectable()
export class PosPricingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly summaries: ProjectionSummaries,
  ) {}

  /** `posGetPricingManifest`. `appliedTag` is the strong form of the till's `If-None-Match`. */
  manifest(scope: DeviceScope, appliedTag: string | null): Promise<ManifestAnswer> {
    return this.withSummary(scope, async (client) => {
      // Authority first: a cutover publishes and flips it together, so `pricing` is never paired
      // with a revision from before that cutover, which a till may still have applied.
      const authority = await servedAuthority(client, scope.tenantId);
      const { timezone, current } = await requireHead(client, scope);
      const { value, ...level } = resolveOfflineSettings(await latestRevisions(client, scope.tenantId, scope.storeId)).effective;
      const freshness: Freshness = { ...value, ...level };
      const storeRevision = current?.revision ?? null;
      const etag = manifestTag({ storeId: scope.storeId, storeRevision, authority, policyRevisionId: freshness.policyRevisionId });
      if (etag === appliedTag) return { etag, serverTime: await this.checkedAt(client, scope), body: null };

      let content: Pick<ManifestBody, "contentHash" | "entryCount" | "urgent"> = { contentHash: null, entryCount: 0, urgent: false };
      if (current !== null) {
        const key = projectionKey(scope, timezone, current);
        const summary = this.summaries.peek(key);
        if (summary === undefined) return new SummaryNeeded(key);
        content = { ...summary, urgent: await this.isUrgent(client, scope, appliedTag, current.revision, freshness) };
      }
      const serverTime = await this.checkedAt(client, scope);
      return { etag, serverTime, body: { authority, storeRevision, timeBasisEpoch: TIME_BASIS_EPOCH, serverTime, ...content, freshness } };
    });
  }

  /** `posGetPricingSnapshot`: one page of the pair's projection, whatever the tenant's authority. */
  snapshot(scope: DeviceScope, query: SnapshotQuery): Promise<SnapshotBody> {
    return this.withSummary(scope, async (client) => {
      const { timezone, current } = await requirePair(client, scope, query.revision, query.epoch);
      if (current === null || current.revision !== query.revision) {
        throw new ConflictException({
          code: "pricing_revision_superseded",
          message: "A newer pricing revision is current for this store. Read the manifest again.",
        });
      }
      const after = pageStart(query.page_token, scope.storeId, query.revision);
      const key = projectionKey(scope, timezone, current);
      const { entries, next } = await readPage(client, key, after, query.limit ?? DEFAULT_PAGE_ENTRIES);
      const summary = next === null ? this.summaries.peek(key) : null;
      if (summary === undefined) return new SummaryNeeded(key);
      return {
        storeRevision: query.revision,
        timeBasisEpoch: TIME_BASIS_EPOCH,
        serverTime: (await serverNow(client)).toISOString(),
        entries,
        nextPageToken:
          next === null
            ? null
            : encodeOpaque({ s: scope.storeId, r: query.revision, e: TIME_BASIS_EPOCH, p: next.productId, u: next.sellUnit }),
        ...summary,
      };
    });
  }

  /** `posReportPricingAck`. Resolves to the server time once recorded, or already recorded. */
  acknowledge(scope: DeviceScope, ack: PricingAck): Promise<string> {
    return this.inTenant(scope, async (client) => {
      await requirePair(client, scope, ack.storeRevision, ack.timeBasisEpoch);
      const state = await lockDeviceState(client, scope);
      const now = await serverNow(client);
      const next = foldAck(state, ack, now);
      if (next !== null) await writeDeviceState(client, scope, next);
      return now.toISOString();
    });
  }

  /** `posReportPricingClockIncidents`. All or nothing. Resolves to the server time. */
  reportIncidents(scope: DeviceScope, report: ClockIncidentReport): Promise<string> {
    return this.inTenant(scope, async (client) => {
      await requireHead(client, scope);
      const ranAheadEpisodes = await insertIncidents(client, scope, report.incidents);
      if (ranAheadEpisodes.length > 0) {
        // Durable retroactive revalidation (spec 043 §9.3): committed atomically with the incidents.
        await emitOutboxEvent(client, {
          eventType: OUTBOX_EVENT_TYPES.PRICING_CLOCK_INCIDENT_RECORDED,
          tenantId: scope.tenantId,
          storeId: scope.storeId,
          payload: {
            store_id: scope.storeId,
            device_id: scope.deviceId,
            episodes: ranAheadEpisodes,
          },
        });
      }
      return (await serverNow(client)).toISOString();
    });
  }

  /** Records the device's check and returns its time, the answer's `serverTime`. */
  private async checkedAt(client: PoolClient, scope: DeviceScope): Promise<string> {
    const at = await serverNow(client);
    await recordCheck(client, scope, at);
    return at.toISOString();
  }

  private async isUrgent(
    client: PoolClient,
    scope: DeviceScope,
    appliedTag: string | null,
    current: number,
    freshness: Freshness,
  ): Promise<boolean> {
    const claimed = appliedRevisionOf(appliedTag, scope.storeId);
    // A tag naming a revision this Store never had says nothing about what is applied.
    const applied = claimed !== null && (await storeHadRevision(client, scope, claimed)) ? claimed : 0;
    return hasUrgentRevision(client, scope, { applied, current }, freshness.pollIntervalSeconds);
  }

  private inTenant<T>(scope: DeviceScope, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: scope.tenantId, isPlatformAdmin: false }, work);
  }

  /** Runs `attempt` in a transaction; when it needs a summary, waits for it with no connection held and runs it again. */
  private async withSummary<T>(scope: DeviceScope, attempt: (client: PoolClient) => Promise<T | SummaryNeeded>): Promise<T> {
    for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
      const answer = await this.inTenant(scope, attempt);
      if (!(answer instanceof SummaryNeeded)) return answer;
      await this.summaries.get(answer.key);
    }
    throw new Error("pricing projection kept changing while it was read");
  }
}

/** One page: at most `limit` keys, fewer entries when some have no segment left. */
async function readPage(
  client: PoolClient,
  key: ProjectionKey,
  after: PriceKey | null,
  limit: number,
): Promise<{ entries: ProjectionEntry[]; next: PriceKey | null }> {
  const entries: ProjectionEntry[] = [];
  let read = 0;
  let last: PriceKey | null = null;
  for await (const { productId, sellUnit, entry } of projectKeys(client, key, after)) {
    // One key more than the page holds: it exists, so there is a next page.
    if (read === limit) return { entries, next: last };
    if (entry !== null) entries.push(entry);
    read += 1;
    last = { productId, sellUnit };
  }
  return { entries, next: null };
}
