/**
 * RTV-20 B4 — the Backend-Core pricing stream client (`pricing/pos-pricing.yaml`):
 *
 *   manifest  GET /api/pos/v1/pricing/manifest   (device bearer, If-None-Match)
 *   snapshot  GET /api/pos/v1/pricing/snapshot   (device bearer)
 *   acks      POST /api/pos/v1/pricing/acks      (device bearer)
 *   incidents POST /api/pos/v1/pricing/clock-incidents (device bearer)
 *
 * Every request says `X-Pos-Pricing-Capable: 1`. To Backend-Core that means this build can switch a
 * till to the new prices, and it records the device as ready for the cutover. So nothing may call this
 * client before that is true (`bootstrap/pricing-stream.ts`).
 *
 * Backend-Core only; never ERPNext / Frappe / the Connector. The device token is an explicit
 * argument; the client never reads, logs or stores it. Never throws.
 */
import { createBackendTransport, type BackendAnswer, type FetchLike } from '../http/transport.js';
import type { PricingPair } from './wire.js';

const PRICING_PATH = '/api/pos/v1/pricing';
const REQUEST_TIMEOUT_MS = 15_000;
/** A page of 500 products with long schedules stays far below this. */
const MAX_BODY_BYTES = 24 * 1024 * 1024;
/** A proxy that compresses the answer may weaken the tag; Backend-Core accepts it back. */
const ETAG = /^(W\/)?"[\x21\x23-\x7E]{1,128}"$/;

type ManifestAnswer =
  | { readonly kind: 'ok'; readonly body: unknown; readonly etag: string | null }
  | { readonly kind: 'not_modified'; readonly serverTime: string | null }
  /** Any other answer, or none: the till keeps what it holds and asks again later. */
  | { readonly kind: 'unavailable'; readonly status: number | null };

type SnapshotAnswer =
  | { readonly kind: 'ok'; readonly body: unknown }
  /** The pair is no longer the Store's current one: read the manifest again. */
  | { readonly kind: 'superseded' }
  | { readonly kind: 'unavailable'; readonly status: number | null };

export interface WireAck {
  readonly status: 'received' | 'applied' | 'failed';
  readonly storeRevision: number;
  readonly timeBasisEpoch: number;
  readonly clockState: 'anchored' | 'unverified' | 'suspect';
  /** Present exactly for `failed`. */
  readonly failureCode?: string;
  /** Present exactly for `applied`. */
  readonly deviceAppliedAt?: string;
}

export interface WireClockIncident {
  readonly kind: 'ran_ahead' | 'rolled_back';
  readonly untrustedEpisode: number;
  readonly byMs: number;
  readonly trustedFloor: string;
  readonly from: string;
  readonly anchoredAt: string;
}

export interface PricingStreamClient {
  manifest(deviceToken: string, ifNoneMatch: string | null): Promise<ManifestAnswer>;
  snapshot(
    deviceToken: string,
    pair: PricingPair,
    pageToken: string | null,
  ): Promise<SnapshotAnswer>;
  /** The status of the answer, or null when there was none. */
  ack(deviceToken: string, ack: WireAck): Promise<number | null>;
  /** The status of the answer, or null when there was none. */
  clockIncidents(
    deviceToken: string,
    incidents: readonly WireClockIncident[],
  ): Promise<number | null>;
}

function isSuperseded(answer: BackendAnswer): boolean {
  const body = answer.json as { error?: { code?: unknown } | null } | null | undefined;
  return answer.status === 409 && body?.error?.code === 'pricing_revision_superseded';
}

export function createPricingStreamClient(deps: {
  readonly baseUrl: string;
  readonly fetch: FetchLike;
}): PricingStreamClient {
  const transport = createBackendTransport({
    baseUrl: deps.baseUrl,
    fetch: deps.fetch,
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
  });
  const headers = { Accept: 'application/json', 'X-Pos-Pricing-Capable': '1' };
  const report = async (path: string, bearer: string, body: unknown): Promise<number | null> => {
    const answer = await transport.send({
      method: 'POST',
      path: `${PRICING_PATH}/${path}`,
      bearer,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return answer?.status ?? null;
  };

  return {
    async manifest(deviceToken, ifNoneMatch) {
      const answer = await transport.send({
        method: 'GET',
        path: `${PRICING_PATH}/manifest`,
        bearer: deviceToken,
        headers: { ...headers, ...(ifNoneMatch === null ? {} : { 'If-None-Match': ifNoneMatch }) },
        readHeaders: ['etag', 'x-server-time'],
      });
      if (answer?.status === 200) {
        const etag = answer.headers?.['etag'] ?? '';
        return { kind: 'ok', body: answer.json, etag: ETAG.test(etag) ? etag : null };
      }
      // A 304 to an unconditional read is off-contract: never trust it as "unchanged".
      if (answer?.status === 304 && ifNoneMatch !== null) {
        return { kind: 'not_modified', serverTime: answer.headers?.['x-server-time'] ?? null };
      }
      return { kind: 'unavailable', status: answer?.status ?? null };
    },

    async snapshot(deviceToken, pair, pageToken) {
      const query = new URLSearchParams({
        revision: String(pair.revision),
        epoch: String(pair.epoch),
        ...(pageToken === null ? {} : { page_token: pageToken }),
      });
      const answer = await transport.send({
        method: 'GET',
        path: `${PRICING_PATH}/snapshot?${query.toString()}`,
        bearer: deviceToken,
        headers,
      });
      if (answer?.status === 200) return { kind: 'ok', body: answer.json };
      if (answer !== null && isSuperseded(answer)) return { kind: 'superseded' };
      return { kind: 'unavailable', status: answer?.status ?? null };
    },

    ack: (deviceToken, ack) => report('acks', deviceToken, ack),
    clockIncidents: (deviceToken, incidents) =>
      report('clock-incidents', deviceToken, { incidents }),
  };
}
