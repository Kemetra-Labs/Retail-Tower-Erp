/**
 * RT-217 — the registry of every Backend-Core call the POS makes.
 *
 * Each entry drives the REAL production client against a recording `fetch`, so the
 * suite observes the method, URL and `Authorization` header the client actually
 * sends; nothing about the request is declared by hand except the path template it
 * should resolve to. Each credential seam is fed the credential the composition
 * root (`src/main/index.ts`) wires into it in production, as a recognisable
 * sentinel; `wiring` names that source.
 *
 * Completeness is enforced by the suite, not by convention:
 *   - every `src/**` module that calls an injected `fetch` must appear in
 *     `CLIENT_MODULES` (or `NON_BACKEND_CORE_TRANSPORTS`) with its exact number of
 *     call sites;
 *   - every Backend-Core path literal (`/api/...`) in a client module must belong
 *     to a registered call;
 *   - for a factory-built client, its method set must equal the registered set.
 * A new client or client method therefore fails the suite until it is registered
 * here — and once registered, it is checked against the pinned contract.
 */
import { createBackendClient } from '../../../src/main/operator/backend-client.js';
import { createBrandingClient } from '../../../src/main/branding/branding-client.js';
import { createPolicyClient } from '../../../src/main/cash-variance-policy/policy-client.js';
import { createDetailsClient } from '../../../src/main/receipt-details/details-client.js';
import { createOfferPackClient } from '../../../src/main/offers/offer-pack-client.js';
import { createPricingStreamClient } from '../../../src/main/pricing/pricing-stream-client.js';
import { createAuditSyncClient } from '../../../src/main/audit/audit-sync-client.js';
import type { AuditEvent } from '../../../src/shared/audit/event-shape.js';
import { createCashierAdmissionClient } from '../../../src/main/operator/cashier-admission-client.js';
import { createNetwork } from '../../../src/main/pairing/network.js';
import { createReadDownClient } from '../../../src/main/catalogue/read-down/read-down-client.js';
import { createSaleSyncClient } from '../../../src/main/sales-sync/create-sale-sync-client.js';
import type { CaptureSalePayload } from '../../../src/main/sales-sync/capture-payload.js';
import { createReturnsClient } from '../../../src/main/returns/returns-client.js';
import { createReturnsStatusClient } from '../../../src/main/returns/returns-status-client.js';
import { createSaleVoidClient } from '../../../src/main/sale-void/sale-void-client.js';
import {
  createSaleHistoryClient,
  type SaleHistoryCredential,
} from '../../../src/main/sale-history/sale-history-client.js';
import type { QueuedShiftFact } from '../../../src/main/shift-cashup/shift-cashup-repo.js';
import type { ShiftFactKind } from '../../../src/main/shift-cashup/shift-wire.js';
import { createShiftSyncClient } from '../../../src/main/shift-cashup/shift-sync-client.js';
import { buildForcedCloseShiftRequest } from '../../../src/main/shift-cashup/shift-wire.js';
import { validateVoucher } from '../../../src/main/payments/voucher-authority-client/validate.js';
import { redeemVoucher } from '../../../src/main/payments/voucher-authority-client/redeem.js';
import { releaseVoucher } from '../../../src/main/payments/voucher-authority-client/release.js';
import { reverseVoucher } from '../../../src/main/payments/voucher-authority-client/reverse.js';
import { runLivenessProbe } from '../../../src/main/terminal-status/liveness-probe.js';
import { createBackendTransport } from '../../../src/main/http/transport.js';
import { createTelemetryConfigClient } from '../../../src/main/observability/telemetry-config.js';
import { createAvailabilityClient } from '../../../src/main/availability/availability-client.js';
import { createSafetyFeedClient } from '../../../src/main/inventory-safety/safety-feed-client.js';
import {
  createTrackedLinesClient,
  type TrackedLineCredential,
} from '../../../src/main/tracked-lines/tracked-lines-client.js';
import { createHeartbeatClient } from '../../../src/main/device-health/heartbeat-client.js';
import { createBackendRotationClient } from '../../../src/main/device-token-rotation/rotation-client.js';
import { createUnknownItemCaptureClient } from '../../../src/main/unknown-items/capture-client.js';
import { createLostDemandClient } from '../../../src/main/lost-demand/event-client.js';
import { createQuarantineUploadClient } from '../../../src/main/quarantine-upload/quarantine-upload-client.js';
import {
  CAPTURE_TERMINAL_TAG,
  createTunnelRequestExecutor,
} from '../../../src/main/observability/tunnel-transport.js';
import type { HttpMethod } from './openapi-index.js';

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Base URL the harness gives every client. */
export const BASE_URL = 'https://backend-core.contract.invalid';

/**
 * Sentinel credentials. The suite classifies an observed request by which of these
 * it carries as `Authorization: Bearer <sentinel>`.
 */
export const SENTINEL = {
  device: 'sentinel-device-token',
  'operator-jwt': 'sentinel-operator-identity-jwt',
  'operator-envelope': 'sentinel-pos-operator-envelope',
} as const;

const SALE_REF = '0190a3c4-5b6d-7e8f-9a0b-1c2d3e4f5a6b';
const UUID = '0190a3c4-0000-4000-8000-000000000001';

const NOOP_LOGGER = {
  info: (): void => undefined,
  warn: (): void => undefined,
  error: (): void => undefined,
};

const CAPTURE_PAYLOAD: CaptureSalePayload = {
  externalId: 'pos-pulse:contract-conformance',
  sourceSystem: 'pos-pulse',
  tenantId: 't1',
  branchId: 'b1',
  terminalId: 'term-1',
  operatorId: 'op-1',
  occurredAt: '2026-10-04T10:00:00.000Z',
  totalMinor: 1000,
  lines: [
    {
      lineRef: 'l1',
      productRef: 'p1',
      lineName: 'Item',
      quantity: 1,
      unitPriceMinor: 1000,
      lineAmountMinor: 1000,
    },
  ],
};

const SHIFT_TERMINAL = 'term-1';

/** A queued manager-envelope forced close (RT-554), built by the real wire builder. */
function forcedCloseEnvelopeFact(): { terminalId: string; fact: QueuedShiftFact } {
  const built = buildForcedCloseShiftRequest({
    currencyCode: 'EGP',
    forcedReason: 'cashier_no_show',
    fact: {
      shiftId: UUID,
      closedAt: '2026-10-05T16:00:00.000Z',
      closingUserId: UUID,
      openingFloatMinor: 50_000,
      cashSalesTotalMinor: 0,
      cashRefundsTotalMinor: 0,
      payInTotalMinor: 0,
      payOutTotalMinor: 0,
      expectedCashMinor: 50_000,
      countedCashMinor: 50_000,
      varianceMinor: 0,
      saleCount: 0,
      cashRefundReturnRefs: [],
      cashVoidPayouts: [],
      cashVoidExceptions: [],
    },
  });
  return {
    terminalId: SHIFT_TERMINAL,
    fact: {
      seq: 1,
      factKind: 'close',
      shiftId: UUID,
      authPath: 'envelope',
      idempotencyKey: built.request.idempotencyKey,
      requestBody: built.request.body,
      attemptCount: 0,
    },
  };
}

/** A queued device-path shift fact (RT-17); the client sends its stored bytes as they are. */
function shiftFact(factKind: ShiftFactKind): { terminalId: string; fact: QueuedShiftFact } {
  return {
    terminalId: SHIFT_TERMINAL,
    fact: {
      seq: 1,
      factKind,
      shiftId: UUID,
      authPath: 'device',
      idempotencyKey: `pos-pulse-shift-${factKind}:${UUID}`,
      requestBody: '{}',
      attemptCount: 0,
    },
  };
}

export interface ClientCall {
  /** `<client>.<method>` — must equal the client's own method / function name. */
  readonly id: string;
  /** Repo-relative module that issues the request. */
  readonly module: string;
  readonly method: HttpMethod;
  /** The Backend-Core contract path template this call must resolve to. */
  readonly pathTemplate: string;
  /** The composition-root source of the credential this call's seam receives. */
  readonly wiring: string;
  /** Drive the real client once through `fetch`. */
  readonly invoke: (fetch: FetchLike) => Promise<unknown>;
}

export interface ClientModule {
  readonly module: string;
  /**
   * Exact count of injected-`fetch` call expressions in the module; 0 for a client
   * built on the shared transport (RT-880), which makes the call on its behalf.
   */
  readonly fetchCallSites: number;
  /**
   * For factory-built clients: build one, so the suite can compare its method set
   * with the registered calls. Omitted for modules exporting one function per call.
   */
  readonly surface?: (fetch: FetchLike) => object;
}

const backendClient = (fetch: FetchLike): ReturnType<typeof createBackendClient> =>
  createBackendClient({ baseUrl: BASE_URL, fetch });
const returnsClient = (fetch: FetchLike): ReturnType<typeof createReturnsClient> =>
  createReturnsClient({ baseUrl: BASE_URL, fetch });
/** RT-1498 close slice: the affirmative return status read (RT-1548), on the shared transport. */
const returnsStatusClient = (fetch: FetchLike): ReturnType<typeof createReturnsStatusClient> =>
  createReturnsStatusClient({ baseUrl: BASE_URL, fetch });
const saleVoidClient = (fetch: FetchLike): ReturnType<typeof createSaleVoidClient> =>
  createSaleVoidClient({ baseUrl: BASE_URL, fetch });
const saleHistoryClient = (fetch: FetchLike): ReturnType<typeof createSaleHistoryClient> =>
  createSaleHistoryClient({ baseUrl: BASE_URL, fetch });
/** RT-542: both credential paths of every sale-history call (OD-534-1). */
const SALE_HISTORY_CREDENTIALS: readonly SaleHistoryCredential[] = [
  { kind: 'envelope', token: SENTINEL['operator-envelope'] },
  { kind: 'device', token: SENTINEL.device, admissionId: UUID },
];
const SALE_HISTORY_MODULE = 'src/main/sale-history/sale-history-client.ts';
const SALE_HISTORY_WIRING =
  'sale-history-credential.ts: manager/admin = the session envelope (operatorEnvelopeHolder); cashier = createSendableDeviceTokenRead + the session own X-Cashier-Admission';
async function eachSaleHistoryCredential(
  call: (credential: SaleHistoryCredential) => Promise<unknown>,
): Promise<void> {
  await Promise.all(SALE_HISTORY_CREDENTIALS.map((credential) => call(credential)));
}
const brandingClient = (fetch: FetchLike): ReturnType<typeof createBrandingClient> =>
  createBrandingClient({ baseUrl: BASE_URL, fetch });
const BRANDING_MODULE = 'src/main/branding/branding-client.ts';
const availabilityClient = (fetch: FetchLike): ReturnType<typeof createAvailabilityClient> =>
  createAvailabilityClient({
    baseUrl: BASE_URL,
    fetch,
    readToken: () => Promise.resolve(SENTINEL.device),
  });
const AVAILABILITY_MODULE = 'src/main/availability/availability-client.ts';
const safetyFeedClient = (fetch: FetchLike): ReturnType<typeof createSafetyFeedClient> =>
  createSafetyFeedClient({
    baseUrl: BASE_URL,
    fetch,
    readToken: () => Promise.resolve(SENTINEL.device),
  });
const SAFETY_FEED_MODULE = 'src/main/inventory-safety/safety-feed-client.ts';
const trackedLinesClient = (fetch: FetchLike): ReturnType<typeof createTrackedLinesClient> =>
  createTrackedLinesClient({ baseUrl: BASE_URL, fetch });
const TRACKED_LINES_MODULE = 'src/main/tracked-lines/tracked-lines-client.ts';
/** RT-454 S3: both credential paths of every tracked-lines call (as on captureSale). */
const TRACKED_LINE_CREDENTIALS: readonly TrackedLineCredential[] = [
  { kind: 'envelope', token: SENTINEL['operator-envelope'] },
  { kind: 'device', token: SENTINEL.device, operatorUserId: UUID },
];
const TRACKED_LINES_WIRING =
  'bootstrap/tracked-lines.ts, tracked-line-credential.ts: manager/admin = the session envelope (operatorEnvelopeHolder); cashier = readSendableDeviceToken + the session user as operatorUserId; only while the safety feed says tracked selling is on';
async function eachTrackedLineCredential(
  call: (credential: TrackedLineCredential) => Promise<unknown>,
): Promise<void> {
  await Promise.all(TRACKED_LINE_CREDENTIALS.map((credential) => call(credential)));
}
const policyClient = (fetch: FetchLike): ReturnType<typeof createPolicyClient> =>
  createPolicyClient({ baseUrl: BASE_URL, fetch });
const POLICY_MODULE = 'src/main/cash-variance-policy/policy-client.ts';
const detailsClient = (fetch: FetchLike): ReturnType<typeof createDetailsClient> =>
  createDetailsClient({ baseUrl: BASE_URL, fetch });
const DETAILS_MODULE = 'src/main/receipt-details/details-client.ts';
const offerPackClient = (fetch: FetchLike): ReturnType<typeof createOfferPackClient> =>
  createOfferPackClient({ baseUrl: BASE_URL, fetch });
const OFFER_PACK_MODULE = 'src/main/offers/offer-pack-client.ts';
const pricingStreamClient = (fetch: FetchLike): ReturnType<typeof createPricingStreamClient> =>
  createPricingStreamClient({ baseUrl: BASE_URL, fetch });
const PRICING_STREAM_MODULE = 'src/main/pricing/pricing-stream-client.ts';
const PRICING_STREAM_WIRING =
  'bootstrap/pricing-stream.ts worker (switched off in this build): `readDeviceToken` = createSendableDeviceTokenReader';
const unknownItemCaptureClient = (
  fetch: FetchLike,
): ReturnType<typeof createUnknownItemCaptureClient> =>
  createUnknownItemCaptureClient({ baseUrl: BASE_URL, fetch });
const UNKNOWN_ITEM_CAPTURE_MODULE = 'src/main/unknown-items/capture-client.ts';
const lostDemandClient = (fetch: FetchLike): ReturnType<typeof createLostDemandClient> =>
  createLostDemandClient({ baseUrl: BASE_URL, fetch });
const LOST_DEMAND_MODULE = 'src/main/lost-demand/event-client.ts';
const quarantineUploadClient = (
  fetch: FetchLike,
): ReturnType<typeof createQuarantineUploadClient> =>
  createQuarantineUploadClient({ baseUrl: BASE_URL, fetch });
const QUARANTINE_UPLOAD_MODULE = 'src/main/quarantine-upload/quarantine-upload-client.ts';
/**
 * RT-1231: the audit upload. Device auth is the body `device_token_attestation`
 * (fed the device sentinel); the optional operator-JWT header is never sent, so
 * the suite observes `none`, which the contract's `- {}` accepts.
 */
const auditSyncClient = (fetch: FetchLike): ReturnType<typeof createAuditSyncClient> =>
  createAuditSyncClient({
    baseUrl: BASE_URL,
    fetch,
    readDeviceToken: () => Promise.resolve(SENTINEL.device),
  });
const AUDIT_SYNC_MODULE = 'src/main/audit/audit-sync-client.ts';
const AUDIT_EVENT: AuditEvent = {
  event_id: UUID,
  tenant_id: UUID,
  branch_id: UUID,
  originating_terminal_id: UUID,
  acting_operator_id: 'op-1',
  session_id: null,
  shift_id: null,
  action_category: 'operator.session.takeover',
  created_at: '2026-10-04T10:00:00.000Z',
  approving_supervisor_id: null,
  payload: {},
};
const readDownClient = (fetch: FetchLike): ReturnType<typeof createReadDownClient> =>
  createReadDownClient({
    baseUrl: BASE_URL,
    fetch,
    getDeviceToken: () => Promise.resolve(SENTINEL.device),
  });
const saleSyncClient = (fetch: FetchLike): ReturnType<typeof createSaleSyncClient> =>
  createSaleSyncClient({
    baseUrl: BASE_URL,
    fetch,
    getOperatorToken: () => SENTINEL['operator-envelope'],
    getDeviceToken: () => Promise.resolve(SENTINEL.device),
    currentTerminalId: () => CAPTURE_PAYLOAD.terminalId,
  });
const shiftSyncClient = (fetch: FetchLike): ReturnType<typeof createShiftSyncClient> =>
  createShiftSyncClient({
    baseUrl: BASE_URL,
    fetch,
    detector: { observe: () => undefined },
    getDeviceToken: () => Promise.resolve(SENTINEL.device),
    currentTerminalId: () => SHIFT_TERMINAL,
    // RT-554: a forced close goes out under a manager / admin's operator envelope.
    getEnvelope: () => SENTINEL['operator-envelope'],
  });
const pairingNetwork = (fetch: FetchLike): ReturnType<typeof createNetwork> =>
  createNetwork({ baseUrl: BASE_URL, fetch });
const cashierAdmissionClient = (
  fetch: FetchLike,
): ReturnType<typeof createCashierAdmissionClient> =>
  createCashierAdmissionClient({
    baseUrl: BASE_URL,
    fetch,
    getDeviceToken: () => Promise.resolve(SENTINEL.device),
  });

const telemetryConfigClient = (fetch: FetchLike): ReturnType<typeof createTelemetryConfigClient> =>
  createTelemetryConfigClient({
    transport: createBackendTransport({
      baseUrl: BASE_URL,
      fetch,
      timeoutMs: 10_000,
      maxBodyBytes: 4096,
    }),
    readToken: () => Promise.resolve(SENTINEL.device),
  });

const heartbeatClient = (fetch: FetchLike): ReturnType<typeof createHeartbeatClient> =>
  createHeartbeatClient({ baseUrl: BASE_URL, fetch });

const rotationClient = (fetch: FetchLike): ReturnType<typeof createBackendRotationClient> =>
  createBackendRotationClient(BASE_URL, fetch);

const BACKEND_CLIENT = 'src/main/operator/backend-client.ts';
const CASHIER_ADMISSION_CLIENT = 'src/main/operator/cashier-admission-client.ts';
const CASHIER_ADMISSION_WIRING =
  'index.ts createCashierAdmissionClient: `getDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)';
const VOUCHER_DIR = 'src/main/payments/voucher-authority-client';
// RT-1110: the voucher clients use the device scheme. Only the deferred-reversal resolver binds
// the reverse client in production (the voucher tender is off for the pilot, RT-103); validate and
// redeem are reached through handlers whose deps are injected, so they have no boot binding yet.
const VOUCHER_REVERSE_WIRING =
  'bootstrap/payments-cart.ts startDeferredReversalResolver: `getDeviceToken` = readSendableDeviceToken (index.ts createSendableDeviceTokenReader; paired only; never once revoked, RT-215)';
const VOUCHER_HANDLER_WIRING =
  'not bound at boot (voucher tender is off for the pilot, RT-103): the handler dep is injected; a binding must pass `getDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)';
const SHIFT_SYNC_CLIENT = 'src/main/shift-cashup/shift-sync-client.ts';
const SHIFT_SYNC_WIRING =
  'not wired yet (RT-17 slice 3 part 3): `getDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)';
const SHIFT_SYNC_ENVELOPE_WIRING =
  'index.ts startShiftSync: `getEnvelope` = createManagerEnvelopeReader (the manager / admin session envelope from operatorEnvelopeHolder; null for a cashier session)';

const LIVENESS_PROBE = 'src/main/terminal-status/liveness-probe.ts';
const TELEMETRY_CONFIG_MODULE = 'src/main/observability/telemetry-config.ts';
const TUNNEL_TRANSPORT_MODULE = 'src/main/observability/tunnel-transport.ts';
const HEARTBEAT_MODULE = 'src/main/device-health/heartbeat-client.ts';
const ROTATION_MODULE = 'src/main/device-token-rotation/rotation-client.ts';
const TELEMETRY_WIRING =
  'bootstrap/telemetry.ts bind(): `readToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215), on the shared base fetch BEFORE the terminal-status observer (a telemetry 401 never counts toward a revocation)';

export const CLIENT_MODULES: readonly ClientModule[] = [
  { module: BACKEND_CLIENT, fetchCallSites: 2, surface: backendClient },
  { module: 'src/main/pairing/network.ts', fetchCallSites: 1, surface: pairingNetwork },
  // RT-1209: on the shared transport. The one fetch site is a pass-through that keeps the response
  // the fetch resolved with, so an answer whose body cannot be read is still mapped from its status.
  { module: CASHIER_ADMISSION_CLIENT, fetchCallSites: 1, surface: cashierAdmissionClient },
  {
    module: 'src/main/catalogue/read-down/read-down-client.ts',
    fetchCallSites: 1,
    surface: readDownClient,
  },
  {
    module: 'src/main/sales-sync/create-sale-sync-client.ts',
    fetchCallSites: 1,
    surface: saleSyncClient,
  },
  // RT-1209: on the shared transport. The one fetch site is a pass-through that watches the call's
  // own error and signal to tell a timeout from a network fault (the transport answers null for both).
  { module: 'src/main/returns/returns-client.ts', fetchCallSites: 1, surface: returnsClient },
  // RT-1498 close slice: the return status read (operator envelope, on the shared transport).
  {
    module: 'src/main/returns/returns-status-client.ts',
    fetchCallSites: 0,
    surface: returnsStatusClient,
  },
  // RT-530: the sale void, under the requester's own operator envelope only.
  { module: 'src/main/sale-void/sale-void-client.ts', fetchCallSites: 0, surface: saleVoidClient },
  // RT-542: the store-wide sales history (envelope or device + cashier admission).
  { module: SALE_HISTORY_MODULE, fetchCallSites: 0, surface: saleHistoryClient },
  // RT-475: the tenant branding read-down (device token, on the shared transport).
  { module: BRANDING_MODULE, fetchCallSites: 0, surface: brandingClient },
  // RT-1578: the store-availability snapshot read (device token, on the shared transport; GET only).
  { module: AVAILABILITY_MODULE, fetchCallSites: 0, surface: availabilityClient },
  // RT-454 S2: the inventory safety feed (device token, on the shared transport; GET only).
  { module: SAFETY_FEED_MODULE, fetchCallSites: 0, surface: safetyFeedClient },
  // RT-454 S3: the lot list and the Tracked Line Validation (envelope or device + operatorUserId).
  { module: TRACKED_LINES_MODULE, fetchCallSites: 0, surface: trackedLinesClient },
  // RT-388: the shift variance policy read (device token, ETag / 304, on the shared transport).
  { module: POLICY_MODULE, fetchCallSites: 0, surface: policyClient },
  // RTV-166: the store's receipt details (device token, ETag / 304, on the shared transport).
  { module: DETAILS_MODULE, fetchCallSites: 0, surface: detailsClient },
  // RT-1339: the store's Offer Pack read-down (device token, ETag / 304, on the shared transport).
  { module: OFFER_PACK_MODULE, fetchCallSites: 0, surface: offerPackClient },
  // RTV-20 B4: the store price list (device token, ETag / 304, on the shared transport).
  { module: PRICING_STREAM_MODULE, fetchCallSites: 0, surface: pricingStreamClient },
  // RT-1231: the D-2 audit upload (device attestation in the body, on the shared transport).
  { module: AUDIT_SYNC_MODULE, fetchCallSites: 0, surface: auditSyncClient },
  // RT-1209: on the shared transport. The one fetch site is a pass-through that keeps the response
  // the fetch resolved with, so an answer whose body cannot be read is still mapped from its status.
  { module: SHIFT_SYNC_CLIENT, fetchCallSites: 1, surface: shiftSyncClient },
  { module: `${VOUCHER_DIR}/validate.ts`, fetchCallSites: 1 },
  { module: `${VOUCHER_DIR}/redeem.ts`, fetchCallSites: 1 },
  { module: `${VOUCHER_DIR}/reverse.ts`, fetchCallSites: 1 },
  // RTV-141: the voucher release (device token, on the shared transport).
  {
    module: `${VOUCHER_DIR}/release.ts`,
    fetchCallSites: 0,
    surface: () => ({ releaseVoucher }),
  },
  // RT-602: the connection monitor's credential-free liveness probe.
  { module: LIVENESS_PROBE, fetchCallSites: 1 },
  // RT-1253: the POS error-reporting tunnel (device bearer): the config read (on the shared
  // transport) and the envelope forward.
  { module: TELEMETRY_CONFIG_MODULE, fetchCallSites: 0, surface: telemetryConfigClient },
  { module: TUNNEL_TRANSPORT_MODULE, fetchCallSites: 1 },
  // RT-1312 Phase 1: the device heartbeat with the sale queue counts (device bearer, on the
  // shared transport).
  { module: HEARTBEAT_MODULE, fetchCallSites: 0, surface: heartbeatClient },
  // RT-373: the device token rotation (device bearer, on the shared transport).
  { module: ROTATION_MODULE, fetchCallSites: 0, surface: rotationClient },
  // RT-1490: the unknown-item capture (operator envelope, on the shared transport).
  { module: UNKNOWN_ITEM_CAPTURE_MODULE, fetchCallSites: 0, surface: unknownItemCaptureClient },
  // RT-1836: the lost-demand capture (operator envelope, on the shared transport).
  { module: LOST_DEMAND_MODULE, fetchCallSites: 0, surface: lostDemandClient },
  // RT-1312 Phase 3(c): the sale-quarantine upload (device bearer, on the shared transport).
  { module: QUARANTINE_UPLOAD_MODULE, fetchCallSites: 0, surface: quarantineUploadClient },
];

/** Modules that call `fetch` but not Backend-Core. Each needs a reason. */
export const NON_BACKEND_CORE_TRANSPORTS: ReadonlyArray<{
  readonly module: string;
  readonly fetchCallSites: number;
  readonly reason: string;
}> = [
  {
    module: 'src/main/operator/descope-client.ts',
    fetchCallSites: 1,
    reason:
      'RT-792 Descope password sign-in (the identity provider) — mints the operator-identity JWT; not a Backend-Core route.',
  },
];

/**
 * RT-880 — the SHARED TRANSPORT: it makes the HTTP call for the clients built on it,
 * with the path, credential and headers that registered client passes, so the
 * client's calls stay registered (and driven) under the client module. Each needs a
 * reason.
 */
export const SHARED_TRANSPORTS: ReadonlyArray<{
  readonly module: string;
  readonly fetchCallSites: number;
  readonly reason: string;
}> = [
  {
    module: 'src/main/http/transport.ts',
    fetchCallSites: 1,
    reason:
      'RT-880 createBackendTransport sends the request a registered client builds: it joins the base URL and the client path, adds Authorization: Bearer <the client credential> (none for a body-authenticated route, RT-1231), and arms the timeout; it originates no path of its own. Clients on it: sale history, tenant branding (RT-475), audit upload (RT-1231).',
  },
];

/**
 * RT-215 — transport DECORATORS: they call the fetch they wrap with the request
 * an already-registered client built, unchanged, and originate no request of
 * their own. Each needs a reason.
 */
export const TRANSPORT_DECORATORS: ReadonlyArray<{
  readonly module: string;
  readonly fetchCallSites: number;
  readonly reason: string;
}> = [
  {
    module: 'src/main/bootstrap/telemetry.ts',
    fetchCallSites: 1,
    reason:
      'RT-1253 registerTelemetry late-binds the shared base fetch (the pairing store and token reader do not exist when Sentry is initialised): it calls the bound fetch unchanged with the request the registered telemetry tunnel executor built.',
  },
  {
    module: 'src/main/pairing/device-auth-detector.ts',
    fetchCallSites: 1,
    reason:
      'withDeviceAuthObservation wraps the fetch of the device-bearer clients (cashier admissions, read-down) and only reads the response status for the RT-215 device-401 detector.',
  },
  {
    module: 'src/main/terminal-status/reachability-observation.ts',
    fetchCallSites: 1,
    reason:
      'RT-601 withReachabilityObservation wraps the fetch of the Backend-Core device and operator clients and only reports the response status, or that the request rejected, to the connection monitor; request and response pass through untouched.',
  },
  {
    module: 'src/main/terminal-status/compose-terminal-status.ts',
    fetchCallSites: 1,
    reason:
      'RT-602 trackInFlight wraps the same observed fetch and only counts the request as in flight (no liveness probe meanwhile); request and response pass through untouched.',
  },
  {
    module: 'src/main/observability/build-identity.ts',
    fetchCallSites: 1,
    reason:
      'RT-719 withBuildIdentity wraps the same base fetch and, only on the device-token requests of the thirteen reporting operations, adds the optional X-POS-Build-Commit and X-POS-Contract-Pin headers (pos-terminal-pairing.openapi.yaml "Build identity report"; a header never fails or changes a request); every other request, and the body and response, pass through untouched.',
  },
  {
    module: 'src/main/bootstrap/device-token-rotation.ts',
    fetchCallSites: 1,
    reason:
      'RT-373 wraps the shared backendFetch and only READS the RT-639 rotate-soon hint headers (X-Device-Token-Rotate-After / -Stage) off each answer to schedule a rotation; request and response pass through untouched.',
  },
  {
    module: 'src/main/observability/request-id.ts',
    fetchCallSites: 1,
    reason:
      'RT-634 withRequestId wraps the base fetch of every Backend-Core client and the liveness probe: it adds a fresh UUID X-Request-Id header (OBS-1 contract §2; not declared in the pinned OpenAPI — Backend-Core honours it globally) and logs id, method, path and status; other headers, body and response pass through untouched.',
  },
];

export const CLIENT_CALLS: readonly ClientCall[] = [
  {
    id: 'backendClient.signIn',
    module: BACKEND_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/operators/sign-in',
    wiring: 'sign-in-handler.ts: the Clerk-exchanged JWT (`exchange.jwt`)',
    invoke: (fetch) =>
      backendClient(fetch).signIn(
        { kind: 'manager_admin', device_token_attestation: SENTINEL.device },
        SENTINEL['operator-jwt'],
      ),
  },
  {
    id: 'backendClient.signOut',
    module: BACKEND_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/operators/sign-out',
    wiring: 'sign-out-handler.ts: operatorJwtHolder (`jwtFor`)',
    invoke: (fetch) => backendClient(fetch).signOut({ session_id: UUID }, SENTINEL['operator-jwt']),
  },
  {
    id: 'backendClient.listRoster',
    module: BACKEND_CLIENT,
    method: 'get',
    pathTemplate: '/api/pos/v1/operators/roster',
    wiring: 'pin-management.ts: operatorJwtHolder (the manager session, RT-214)',
    invoke: (fetch) => backendClient(fetch).listRoster(UUID, SENTINEL['operator-jwt']),
  },
  {
    id: 'backendClient.confirmTakeover',
    module: BACKEND_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/operators/takeover/confirm',
    wiring: 'takeover-handler.ts: the proto-session JWT (`proto.jwt`)',
    invoke: (fetch) =>
      backendClient(fetch).confirmTakeover(
        { event_id: UUID, operator_id: 'op-1', device_token_attestation: SENTINEL.device },
        SENTINEL['operator-jwt'],
      ),
  },
  {
    id: 'backendClient.getStuckShifts',
    module: BACKEND_CLIENT,
    method: 'get',
    pathTemplate: '/api/pos/v1/shifts/stuck',
    wiring: 'stuck-shifts-handler.ts: operatorJwtHolder',
    invoke: (fetch) => backendClient(fetch).getStuckShifts(UUID, SENTINEL['operator-jwt']),
  },
  {
    id: 'cashierAdmissionClient.admit',
    module: CASHIER_ADMISSION_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/cashier-admissions',
    wiring: CASHIER_ADMISSION_WIRING,
    invoke: (fetch) =>
      cashierAdmissionClient(fetch).admit({
        mode: 'online',
        user_id: UUID,
        takeover: false,
        idempotency_key: 'pos-cashier-adm-contract-conformance',
      }),
  },
  {
    // RT-1312 F17: the same operation, `mode: reconcile_offline` (strict body, no `takeover`).
    id: 'cashierAdmissionClient.reconcile',
    module: CASHIER_ADMISSION_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/cashier-admissions',
    wiring: CASHIER_ADMISSION_WIRING,
    invoke: (fetch) =>
      cashierAdmissionClient(fetch).reconcile({
        mode: 'reconcile_offline',
        user_id: UUID,
        offline_admitted_at: '2026-11-19T10:00:00.000Z',
        idempotency_key: 'pos-cashier-adm-contract-conformance-reconcile',
      }),
  },
  {
    id: 'cashierAdmissionClient.end',
    module: CASHIER_ADMISSION_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/cashier-admissions/{admission_id}/end',
    wiring: CASHIER_ADMISSION_WIRING,
    invoke: (fetch) => cashierAdmissionClient(fetch).end(UUID, 'contract-conformance-generation'),
  },
  {
    id: 'cashierAdmissionClient.listRoster',
    module: CASHIER_ADMISSION_CLIENT,
    method: 'get',
    pathTemplate: '/api/pos/v1/cashier-admissions/roster',
    wiring: CASHIER_ADMISSION_WIRING,
    invoke: (fetch) => cashierAdmissionClient(fetch).listRoster(),
  },
  {
    id: 'pairingNetwork.pair',
    module: 'src/main/pairing/network.ts',
    method: 'post',
    pathTemplate: '/api/pos/v1/terminals/pair',
    wiring: 'none — pairing precedes any credential (index.ts createNetwork)',
    invoke: (fetch) => pairingNetwork(fetch).pair('ABCD-1234'),
  },
  {
    id: 'readDownClient.fetchSnapshot',
    module: 'src/main/catalogue/read-down/read-down-client.ts',
    method: 'get',
    pathTemplate: '/api/pos/v1/catalog/snapshot',
    wiring:
      'index.ts read-down driver: `getDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)',
    invoke: (fetch) => readDownClient(fetch).fetchSnapshot(),
  },
  {
    // RT-1487: delta sync from the stored snapshot/delta cursor (`posGetCatalogDeltas`).
    id: 'readDownClient.fetchDeltas',
    module: 'src/main/catalogue/read-down/read-down-client.ts',
    method: 'get',
    pathTemplate: '/api/pos/v1/catalog/deltas',
    wiring:
      'index.ts read-down driver: `getDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)',
    invoke: (fetch) => readDownClient(fetch).fetchDeltas('contract-conformance-cursor'),
  },
  {
    id: 'saleSyncClient.postSale',
    module: 'src/main/sales-sync/create-sale-sync-client.ts',
    method: 'post',
    pathTemplate: '/api/pos/v1/sales',
    wiring: 'index.ts: `getOperatorToken` = createSaleSyncTokenReader(…, operatorEnvelopeHolder)',
    invoke: (fetch) => saleSyncClient(fetch).postSale(CAPTURE_PAYLOAD),
  },
  {
    // RT-224 step 2 (Option B, sales.yaml 1.5.0-draft): the device bearer plus the
    // sale's own cashier `operatorUserId` (never the envelope).
    id: 'saleSyncClient.postSaleAsCashier',
    module: 'src/main/sales-sync/create-sale-sync-client.ts',
    method: 'post',
    pathTemplate: '/api/pos/v1/sales',
    wiring: 'index.ts: `getDeviceToken` reads DEVICE_TOKEN_KEY (paired only)',
    invoke: (fetch) => saleSyncClient(fetch).postSaleAsCashier(CAPTURE_PAYLOAD, UUID),
  },
  {
    id: 'returnsClient.readSale',
    module: 'src/main/returns/returns-client.ts',
    method: 'get',
    pathTemplate: '/api/pos/v1/sales/{saleRef}',
    wiring: 'compose-returns.ts: the authorization snapshot envelope (operatorEnvelopeHolder)',
    invoke: (fetch) => returnsClient(fetch).readSale(SALE_REF, SENTINEL['operator-envelope']),
  },
  {
    // RT-1498 close slice (RT-1548, `sales.yaml` 1.28.0-draft): the affirmative recorded / not-recorded read.
    id: 'returnsStatusClient.readStatus',
    module: 'src/main/returns/returns-status-client.ts',
    method: 'get',
    pathTemplate: '/api/pos/v1/sales/{saleRef}/returns/by-provenance/status',
    wiring: 'compose-returns.ts: the authorization snapshot envelope (operatorEnvelopeHolder)',
    invoke: (fetch) =>
      returnsStatusClient(fetch).readStatus(
        {
          saleRef: SALE_REF,
          sourceSystem: 'pos-pulse',
          externalId: 'pos-pulse-return:contract-conformance',
        },
        SENTINEL['operator-envelope'],
      ),
  },
  {
    id: 'returnsClient.recordReturn',
    module: 'src/main/returns/returns-client.ts',
    method: 'post',
    pathTemplate: '/api/pos/v1/sales/{saleRef}/returns',
    wiring: 'compose-returns.ts: the authorization snapshot envelope (operatorEnvelopeHolder)',
    invoke: (fetch) =>
      returnsClient(fetch).recordReturn(
        {
          saleRef: SALE_REF,
          bodyJson: '{}',
          idempotencyKey: 'pos-pulse-return:contract-conformance',
          resend: false,
        },
        SENTINEL['operator-envelope'],
      ),
  },
  {
    // RT-1543: the refund execution of a completed payout (RT-490 R-3, `sales.yaml` 1.13.0-draft).
    id: 'returnsClient.recordRefundExecution',
    module: 'src/main/returns/returns-client.ts',
    method: 'post',
    pathTemplate: '/api/pos/v1/sales/{saleRef}/returns/{returnRef}/executions',
    wiring: 'compose-returns.ts: the authorization snapshot envelope (operatorEnvelopeHolder)',
    invoke: (fetch) =>
      returnsClient(fetch).recordRefundExecution(
        {
          saleRef: SALE_REF,
          returnRef: SALE_REF,
          bodyJson: '{}',
          idempotencyKey: 'pos-pulse-refund-exec:contract-conformance',
        },
        SENTINEL['operator-envelope'],
      ),
  },
  // RT-530: the queued sale void. A manager's or admin's envelope is the requester's own (the
  // server binds `approval.requesterUserId` to it). RT-1403 (RT-530 c12029) adds the cashier's
  // device path below.
  {
    id: 'saleVoidClient.recordVoid',
    module: 'src/main/sale-void/sale-void-client.ts',
    method: 'post',
    pathTemplate: '/api/pos/v1/sales/{saleRef}/void',
    wiring:
      'compose-sale-void.ts: the signed-in requester envelope (operatorEnvelopeHolder), sent only while the requester is the signed-in operator',
    invoke: (fetch) =>
      saleVoidClient(fetch).recordVoid(
        {
          saleRef: SALE_REF,
          bodyJson: '{}',
          idempotencyKey: 'pos-pulse-void:contract-conformance',
        },
        SENTINEL['operator-envelope'],
      ),
  },
  {
    // RT-1403 (RT-530 c12029, sales.yaml 1.26.0-draft, `recordCashierVoid`): a CASHIER's void on
    // its own device-only route: the device bearer plus the cashier's own `operatorUserId` in the
    // body (never the envelope). `recordVoid` above stays the manager envelope route.
    id: 'saleVoidClient.recordVoidAsCashier',
    module: 'src/main/sale-void/sale-void-client.ts',
    method: 'post',
    pathTemplate: '/api/pos/v1/sales/{saleRef}/cashier-void',
    wiring:
      'index.ts: `getDeviceToken` = readSendableDeviceToken (paired only), sent only while the requesting cashier is the signed-in operator',
    invoke: (fetch) =>
      saleVoidClient(fetch).recordVoidAsCashier(
        {
          saleRef: SALE_REF,
          bodyJson: '{}',
          idempotencyKey: 'pos-pulse-void:contract-conformance-device',
        },
        SENTINEL.device,
      ),
  },
  // RT-542: the store-wide sales history, detail and reprint authorization.
  {
    id: 'auditSyncClient.sendBatch',
    module: AUDIT_SYNC_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/audit-events',
    wiring:
      'bootstrap/audit-sync.ts: `readDeviceToken` = createSendableDeviceTokenReader into the body device_token_attestation; no Authorization header (the operator JWT is optional, RT-1231)',
    invoke: (fetch) => auditSyncClient(fetch).sendBatch([AUDIT_EVENT]),
  },
  {
    id: 'brandingClient.read',
    module: BRANDING_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/tenant/branding',
    wiring:
      'bootstrap/branding.ts worker: `readDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)',
    invoke: (fetch) => brandingClient(fetch).read(SENTINEL.device, null),
  },
  {
    id: 'availabilityClient.fetchPage',
    module: AVAILABILITY_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/inventory/availability',
    wiring:
      'bootstrap/availability.ts worker: `readToken` = readSendableDeviceToken (paired only; never once revoked, RT-215), on the shared backendFetch; not observed by the device-401 detector (like branding)',
    invoke: (fetch) => availabilityClient(fetch).fetchPage(UUID, null),
  },
  {
    id: 'safetyFeedClient.fetchSnapshotPage',
    module: SAFETY_FEED_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/inventory-safety/snapshot',
    wiring:
      'bootstrap/inventory-safety.ts worker: `readToken` = readSendableDeviceToken (paired only; never once revoked, RT-215), on the shared backendFetch; not observed by the device-401 detector (like availability)',
    invoke: (fetch) => safetyFeedClient(fetch).fetchSnapshotPage(UUID, 'page-2'),
  },
  {
    id: 'safetyFeedClient.fetchDeltas',
    module: SAFETY_FEED_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/inventory-safety/deltas',
    wiring:
      'bootstrap/inventory-safety.ts worker: `readToken` = readSendableDeviceToken (paired only; never once revoked, RT-215), on the shared backendFetch; not observed by the device-401 detector (like availability)',
    invoke: (fetch) => safetyFeedClient(fetch).fetchDeltas(UUID, 7),
  },
  {
    id: 'trackedLinesClient.listLots',
    module: TRACKED_LINES_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/products/{productId}/tracked-lots',
    wiring: TRACKED_LINES_WIRING,
    invoke: (fetch) =>
      eachTrackedLineCredential((credential) =>
        trackedLinesClient(fetch).listLots(UUID, credential),
      ),
  },
  {
    id: 'trackedLinesClient.validate',
    module: TRACKED_LINES_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/tracked-line-validations',
    wiring: TRACKED_LINES_WIRING,
    invoke: (fetch) =>
      eachTrackedLineCredential((credential) =>
        trackedLinesClient(fetch).validate(
          {
            productId: UUID,
            identity: { code: 'LOT-42', expiryDate: '2027-05-31' },
            quantity: '1',
            selection: 'scanned',
            draftLineRef: 'line-1',
          },
          credential,
        ),
      ),
  },
  {
    id: 'policyClient.read',
    module: POLICY_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/store/cash-variance-policy',
    wiring:
      'bootstrap/variance-policy.ts: `readDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)',
    invoke: (fetch) => policyClient(fetch).read(SENTINEL.device, null),
  },
  {
    id: 'detailsClient.read',
    module: DETAILS_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/store/receipt-details',
    wiring:
      'bootstrap/receipt-details.ts: `readDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)',
    invoke: (fetch) => detailsClient(fetch).read(SENTINEL.device, null),
  },
  {
    id: 'unknownItemCaptureClient.send',
    module: UNKNOWN_ITEM_CAPTURE_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/catalog/unknown-items',
    wiring:
      'bootstrap/unknown-item-capture.ts drain: `getEnvelope` = createSaleSyncTokenReader(operatorSessionManager, operatorEnvelopeHolder)',
    invoke: (fetch) =>
      unknownItemCaptureClient(fetch).send({
        captureId: UUID,
        barcode: '6221000000099',
        envelope: SENTINEL['operator-envelope'],
      }),
  },
  {
    id: 'lostDemandClient.send',
    module: LOST_DEMAND_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/catalog/lost-demand',
    wiring:
      'bootstrap/lost-demand-capture.ts drain: envelope rows = createSaleSyncTokenReader(operatorSessionManager, operatorEnvelopeHolder); RT-1845 rows an admitted cashier recorded = readSendableDeviceToken + that cashier as operator_user_id',
    invoke: async (fetch) => {
      const event = {
        client_event_id: UUID,
        reason: 'not_carried' as const,
        subject: { item_kind: 'barcode' as const, barcode: '6221000000099' },
        quantity: 1,
        business_day: '2026-12-15',
        captured_at: '2026-12-15T10:00:00.000Z',
        attempts: 0,
        cashier_user_id: UUID,
      };
      await Promise.all([
        lostDemandClient(fetch).send({
          event,
          token: SENTINEL['operator-envelope'],
          path: 'envelope',
        }),
        lostDemandClient(fetch).send({ event, token: SENTINEL.device, path: 'device' }),
      ]);
    },
  },
  {
    id: 'quarantineUploadClient.upload',
    module: QUARANTINE_UPLOAD_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/quarantined-sales',
    wiring:
      'bootstrap/sale-quarantine-upload.ts: `readToken` = readSendableDeviceToken (paired only; never once revoked, RT-215), started by bootstrap/device-heartbeat.ts',
    invoke: (fetch) =>
      quarantineUploadClient(fetch).upload(SENTINEL.device, {
        sourceSystem: 'pos-pulse',
        externalId: 'pos-pulse:contract-conformance',
        idempotencyKey: 'pos-pulse:contract-conformance',
        reason: { kind: 'refused', httpStatus: null, errorCode: null },
        tillRecordedAt: '2026-11-19T10:00:00.000Z',
        previousTerminalId: null,
        saleBody: { sourceSystem: 'pos-pulse', externalId: 'pos-pulse:contract-conformance' },
      }),
  },
  {
    id: 'offerPackClient.read',
    module: OFFER_PACK_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/store/offer-pack',
    wiring:
      'bootstrap/offers.ts worker: `readDeviceToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215)',
    invoke: (fetch) => offerPackClient(fetch).read(SENTINEL.device, null),
  },
  {
    id: 'pricingStreamClient.manifest',
    module: PRICING_STREAM_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/pricing/manifest',
    wiring: PRICING_STREAM_WIRING,
    invoke: (fetch) => pricingStreamClient(fetch).manifest(SENTINEL.device, null),
  },
  {
    id: 'pricingStreamClient.snapshot',
    module: PRICING_STREAM_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/pricing/snapshot',
    wiring: PRICING_STREAM_WIRING,
    invoke: (fetch) =>
      pricingStreamClient(fetch).snapshot(SENTINEL.device, { revision: 1, epoch: 0 }, null),
  },
  {
    id: 'pricingStreamClient.ack',
    module: PRICING_STREAM_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/pricing/acks',
    wiring: PRICING_STREAM_WIRING,
    invoke: (fetch) =>
      pricingStreamClient(fetch).ack(SENTINEL.device, {
        status: 'applied',
        storeRevision: 1,
        timeBasisEpoch: 0,
        clockState: 'anchored',
        deviceAppliedAt: '2026-12-23T20:00:00.000Z',
      }),
  },
  {
    id: 'pricingStreamClient.clockIncidents',
    module: PRICING_STREAM_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/pricing/clock-incidents',
    wiring: PRICING_STREAM_WIRING,
    invoke: (fetch) =>
      pricingStreamClient(fetch).clockIncidents(SENTINEL.device, [
        {
          kind: 'ran_ahead',
          untrustedEpisode: 1,
          byMs: 60_000,
          trustedFloor: '2026-12-23T20:00:00.000Z',
          from: '2026-12-23T21:00:00.000Z',
          anchoredAt: '2026-12-23T20:30:00.000Z',
        },
      ]),
  },
  {
    id: 'saleHistoryClient.list',
    module: SALE_HISTORY_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/sale-history',
    wiring: SALE_HISTORY_WIRING,
    invoke: (fetch) =>
      eachSaleHistoryCredential((credential) =>
        saleHistoryClient(fetch).list(
          { from: '2026-10-01', to: '2026-10-16', pageSize: 50, cursor: null },
          credential,
        ),
      ),
  },
  {
    id: 'saleHistoryClient.read',
    module: SALE_HISTORY_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/sale-history/{saleRef}',
    wiring: SALE_HISTORY_WIRING,
    invoke: (fetch) =>
      eachSaleHistoryCredential((credential) =>
        saleHistoryClient(fetch).read(SALE_REF, credential),
      ),
  },
  {
    id: 'saleHistoryClient.authorizeReprint',
    module: SALE_HISTORY_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/sale-history/{saleRef}/reprints',
    wiring: SALE_HISTORY_WIRING,
    invoke: (fetch) =>
      eachSaleHistoryCredential((credential) =>
        saleHistoryClient(fetch).authorizeReprint(
          {
            saleRef: SALE_REF,
            kind: 'duplicate',
            printedAt: '2026-10-16T11:00:00.000Z',
            idempotencyKey: 'pos-pulse-reprint:contract-conformance',
          },
          credential,
        ),
      ),
  },
  // RT-17 slice 3 part 2: the shift outbox drain, device bearer + the stored
  // `operatorUserId` claim (never the envelope; envelope repair rows are not sent).
  {
    id: 'shiftSyncClient.openShift',
    module: SHIFT_SYNC_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/shifts',
    wiring: SHIFT_SYNC_WIRING,
    invoke: (fetch) => shiftSyncClient(fetch).openShift(shiftFact('open')),
  },
  {
    id: 'shiftSyncClient.recordCashMovement',
    module: SHIFT_SYNC_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/shifts/{shift_id}/cash-movements',
    wiring: SHIFT_SYNC_WIRING,
    invoke: (fetch) => shiftSyncClient(fetch).recordCashMovement(shiftFact('movement')),
  },
  {
    id: 'shiftSyncClient.closeShift',
    module: SHIFT_SYNC_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/shifts/{shift_id}/close',
    wiring: SHIFT_SYNC_WIRING,
    invoke: (fetch) => shiftSyncClient(fetch).closeShift(shiftFact('close')),
  },
  // RT-554 (b): a manager's FORCED close, the stored envelope-path bytes (no
  // `operatorUserId`), under the manager envelope (never the device bearer).
  {
    id: 'shiftSyncClient.sendEnvelope',
    module: SHIFT_SYNC_CLIENT,
    method: 'post',
    pathTemplate: '/api/pos/v1/shifts/{shift_id}/close',
    wiring: SHIFT_SYNC_ENVELOPE_WIRING,
    invoke: async (fetch) => shiftSyncClient(fetch).sendEnvelope?.(forcedCloseEnvelopeFact()),
  },
  {
    id: 'validateVoucher',
    module: `${VOUCHER_DIR}/validate.ts`,
    method: 'post',
    pathTemplate: '/api/pos/v1/vouchers/validate',
    wiring: VOUCHER_HANDLER_WIRING,
    invoke: (fetch) =>
      validateVoucher(
        {
          code: 'VOUCHER',
          payment_attempt_id: UUID,
          applied_amount_minor: 100,
          remaining_balance_minor: 100,
          operatorUserId: UUID,
        },
        {
          baseUrl: BASE_URL,
          fetch,
          logger: NOOP_LOGGER,
          idempotencyKey: UUID,
          getDeviceToken: () => Promise.resolve(SENTINEL.device),
        },
      ),
  },
  {
    id: 'redeemVoucher',
    module: `${VOUCHER_DIR}/redeem.ts`,
    method: 'post',
    pathTemplate: '/api/pos/v1/vouchers/redeem',
    wiring: VOUCHER_HANDLER_WIRING,
    invoke: (fetch) =>
      redeemVoucher(
        { payment_attempt_id: UUID, redemption_intent_token: 'intent', operatorUserId: UUID },
        {
          baseUrl: BASE_URL,
          fetch,
          logger: NOOP_LOGGER,
          idempotencyKey: UUID,
          getDeviceToken: () => Promise.resolve(SENTINEL.device),
        },
      ),
  },
  {
    id: 'reverseVoucher',
    module: `${VOUCHER_DIR}/reverse.ts`,
    method: 'post',
    pathTemplate: '/api/pos/v1/vouchers/reverse',
    wiring: VOUCHER_REVERSE_WIRING,
    invoke: (fetch) =>
      reverseVoucher(
        { redemption_id: UUID },
        {
          baseUrl: BASE_URL,
          fetch,
          logger: NOOP_LOGGER,
          idempotencyKey: UUID,
          getDeviceToken: () => Promise.resolve(SENTINEL.device),
        },
      ),
  },
  {
    id: 'voucherAuthority.releaseVoucher',
    module: `${VOUCHER_DIR}/release.ts`,
    method: 'post',
    pathTemplate: '/api/pos/v1/vouchers/release',
    wiring: VOUCHER_REVERSE_WIRING,
    invoke: (fetch) =>
      releaseVoucher(
        { payment_attempt_id: UUID, redemption_intent_token: 'intent' },
        {
          baseUrl: BASE_URL,
          fetch,
          logger: NOOP_LOGGER,
          idempotencyKey: UUID,
          getDeviceToken: () => Promise.resolve(SENTINEL.device),
        },
      ),
  },
  {
    id: 'telemetryConfigClient.read',
    module: TELEMETRY_CONFIG_MODULE,
    method: 'get',
    pathTemplate: '/api/pos/v1/telemetry/config',
    wiring: TELEMETRY_WIRING,
    invoke: (fetch) => telemetryConfigClient(fetch).read(),
  },
  {
    id: 'createTunnelRequestExecutor',
    module: TUNNEL_TRANSPORT_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/telemetry/envelope',
    wiring: TELEMETRY_WIRING,
    invoke: (fetch) =>
      createTunnelRequestExecutor({
        isBound: () => true,
        isEnabled: () => true,
        tunnelUrl: `${BASE_URL}/api/pos/v1/telemetry/envelope`,
        readToken: () => Promise.resolve(SENTINEL.device),
        currentTerminalId: () => UUID,
        fetch,
        timeoutMs: 10_000,
      })({
        body: `{}
{"type":"event"}
{"tags":{"${CAPTURE_TERMINAL_TAG}":"${UUID}"}}
`,
      }),
  },
  {
    id: 'heartbeatClient.report',
    module: HEARTBEAT_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/terminals/heartbeat',
    wiring:
      'bootstrap/device-heartbeat.ts: `readToken` = createSendableDeviceTokenReader (paired only; never once revoked, RT-215), on the shared backendFetch',
    invoke: (fetch) =>
      heartbeatClient(fetch).report(SENTINEL.device, {
        source_clock_at: '2026-11-10T12:00:00.000Z',
      }),
  },
  {
    id: 'rotationClient.rotate',
    module: ROTATION_MODULE,
    method: 'post',
    pathTemplate: '/api/pos/v1/terminals/rotate',
    wiring:
      'bootstrap/device-token-rotation.ts: the token = the pairing store readRotationCredential (paired only; never once revoked, RT-215; bound to the stored pairing, RT-306), on the shared backendFetch',
    invoke: (fetch) =>
      rotationClient(fetch).rotate(SENTINEL.device, '0190d0f1-7c6e-7a10-8b2c-3d4e5f607182'),
  },
  {
    id: 'runLivenessProbe',
    module: LIVENESS_PROBE,
    method: 'get',
    pathTemplate: '/api/v1/health/live',
    wiring:
      'none — the public liveness probe sends no credential (index.ts composeTerminalStatus probe, RT-602)',
    invoke: (fetch) => runLivenessProbe({ fetch, baseUrl: BASE_URL, timeoutMs: 4_000 }),
  },
];
