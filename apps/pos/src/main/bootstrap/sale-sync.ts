import { randomUUID } from 'node:crypto';
import type { IpcMain } from 'electron';
import type { Logger } from 'pino';
import { AuditEmitter } from '../audit/audit-emitter.js';
import { bindAuditEventsStoreDb } from '../audit/audit-events-store.js';
import type { PairedTerminal } from '../app/paired-workers.js';
import type { WorkerRegistry } from '../app/bootstrap-workers.js';
import type { DatabaseHandle } from '../db/client.js';
import { deviceSeqToSend } from '../device-health/device-seq.js';
import { registerSalesSyncHandlers } from '../ipc/sales-sync.js';
import type { JwtHolder } from '../operator/jwt-holder.js';
import { createSaleSyncTokenReader } from '../operator/sale-sync-token.js';
import type { SessionManager } from '../operator/session-manager.js';
import type { DeviceAuthDetector } from '../pairing/device-auth-detector.js';
import {
  createSendableDeviceTokenRead,
  type SendableDeviceTokenReaderDeps,
} from '../pairing/device-token.js';
import type { PairingStore } from '../pairing/store.js';
import { readEngineCutoffs } from '../sales-sync/capture-cutover.js';
import { readTenderRefsSince } from '../sales-sync/tender-refs-cutoff.js';
import {
  CASHIER_CLAIM_REFUSED_RESET_ENV,
  isCashierClaimRefusedResetRequested,
  resetCashierClaimRefusedOnStart,
} from '../sales-sync/cashier-claim-refused-reset.js';
import { composeSaleSyncDevicePath } from '../sales-sync/compose-device-path.js';
import { createSaleSyncClient } from '../sales-sync/create-sale-sync-client.js';
import { createCurrentTerminalResolver } from '../sales-sync/current-terminal.js';
import { SALE_DISCOUNT_CAPTURE_SUPPORTED } from '../sales-sync/discount-hold.js';
import { createDiscountRoleResolver } from '../sales-sync/discount-role-resolver.js';
import { createSaleSyncStateRepo } from '../sales-sync/sale-sync-state-repo.js';
import {
  createSaleSyncEngine,
  logSaleSyncPauseTransition,
  SALE_SYNC_BACKOFF_POLICY,
} from '../sales-sync/sale-sync-engine.js';
import { createSaleSyncStatusReader } from '../sales-sync/sale-sync-status-reader.js';
import { SALE_SYNC_DRAIN_TIMEOUT_MS, scheduleSaleSync } from '../sales-sync/schedule-sale-sync.js';
import { createTerminalSyncAggregateReader } from '../terminal-status/sync-aggregate.js';
import type { TerminalStatusPublisher } from '../terminal-status/terminal-status-publisher.js';
import { auditSyncDepsOf, startAuditSync } from './audit-sync.js';
import { resolveApiBaseUrl } from './env.js';
import type { SalesBridges } from './sales-bridges.js';

/** What `startSaleSyncEngine` closes over from the composition root (RT-900 extraction 6c). */
export interface SaleSyncDeps {
  /** The lock-guarded `ipcMain` the read-only `sales:syncStatus` handler is registered on. */
  guardedIpcMain: IpcMain;
  /** The open database handle the sync state repo uses. */
  db: DatabaseHandle;
  /** The sales repository, reused from the sales bridges (the engine rebuilds each payload from it). */
  salesRepo: SalesBridges['salesRepo'];
  /** The reachability-observed Backend-Core fetch the capture client is built on. */
  backendFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** The operator session the sale-sync token reader reads in-process (never bridged). */
  operatorSessionManager: Pick<SessionManager, 'getCurrent'>;
  /** The operator envelope holder the sale-sync token reader reads (RT-016 D5). */
  operatorEnvelopeHolder: Pick<JwtHolder, 'get'>;
  /** The pairing store: the sendable device-token read and the live terminal id / status. */
  pairingStore: SendableDeviceTokenReaderDeps['pairingStore'] &
    Pick<PairingStore, 'getCurrentTerminalId'>;
  /** The secret store the device token is read from (RT-224 device path). */
  secretStore: SendableDeviceTokenReaderDeps['secretStore'];
  /** The secret key the device token is sealed under. */
  deviceTokenKey: SendableDeviceTokenReaderDeps['deviceTokenKey'];
  /** The 2×401 detector the device-path fetch is tagged for (RT-215 × RT-224). */
  deviceAuthDetector: Pick<DeviceAuthDetector, 'observe'>;
  /** RT-1312 F17: holds a cashier's sales while their offline admission is being reconciled. */
  isSaleHeldForReconcile: (operatorUserId: string) => boolean;
  /** The terminal status publisher; its sync axis reads the sale-sync queue (RT-603). */
  terminalStatusPublisher: Pick<TerminalStatusPublisher, 'setSyncReader'>;
  /** Owns the stop callback for the sale-sync interval, run before the DB handle closes. */
  workerRegistry: Pick<WorkerRegistry, 'register'>;
  mainLogger: Logger;
}

/**
 * Wires the live 011 sale-sync engine for the paired terminal: the capture client, the RT-79 tender
 * and RT-540 receipt rollout gates, the RT-225 support reset, the engine, the read-only
 * `sales:syncStatus` handler, the terminal-status sync axis and the 5 s drain interval. `index.ts`
 * calls it as the second step of the paired-only starter it registers on the latch
 * (`pairedWorkersLatch.register('finalize listener + sale-sync engine', …)`), right after
 * `startFinalizeListener`, at the exact position the inline code held.
 */
export function startSaleSyncEngine(deps: SaleSyncDeps, pairingStatus: PairedTerminal): void {
  const {
    guardedIpcMain,
    db,
    salesRepo,
    backendFetch,
    operatorSessionManager,
    operatorEnvelopeHolder,
    pairingStore,
    secretStore,
    deviceTokenKey,
    deviceAuthDetector,
    isSaleHeldForReconcile,
    terminalStatusPublisher,
    workerRegistry,
    mainLogger,
  } = deps;

  // 011 S5 (T061/T062, #349 cleared) — wire the live sale-sync engine. It
  // drains the (008-owned) outbox UP to DP2 captureSale on an interval,
  // authenticating per-POST with the operator session JWT (read in-process;
  // never bridged). The engine pauses when no operator session is present and
  // resumes on the next tick once a session returns. Idempotency, retry/
  // backoff, and dead-letter are owned by the engine + state repo (unchanged);
  // the live client only transforms the payload + maps HTTP outcomes.
  const saleSyncStateRepo = createSaleSyncStateRepo(db);
  // 016 (D5/D7 + review HIGH): the sale-sync POST authenticates with the
  // opaque pos_operator ENVELOPE only (`operatorAuthorization` scheme) — read
  // in-process per POST through the SEPARATE envelope holder. This is the only
  // pair of call sites that read the envelope; sign-out / stuck-shifts / the
  // takeover-confirm CALL all read the JWT holder (`operator-identity`). 016
  // (D7): X-Device-Attestation is retired from the sale wire (#559), so the
  // client takes no getDeviceAttestation dep. The device token keeps its proper
  // roles (read-down Bearer + sign-in attestation body) elsewhere — untouched.
  // RT-224 step 2 (Option B, Backend-Core #709) — device-path sale capture: a
  // sale with its cashier's `selling_user_id` goes out with the device bearer
  // + that id; any other sale keeps the envelope path. Wiring and its tests:
  // `sales-sync/compose-device-path.ts`. RT-215 × RT-224: the token is the
  // sendable read (null unless paired, null once revoked), and the device
  // path gets its own fetch, tagged for the 2×401 detector.
  const saleSyncDevicePath = composeSaleSyncDevicePath({
    db,
    readToken: createSendableDeviceTokenRead({
      pairingStore,
      secretStore,
      deviceTokenKey,
    }),
    currentTerminalId: () => pairingStore.getCurrentTerminalId(),
    deviceAuth: { fetch: backendFetch, detector: deviceAuthDetector },
    logger: mainLogger,
  });
  const saleSyncClient = createSaleSyncClient({
    baseUrl: resolveApiBaseUrl(),
    fetch: backendFetch,
    getOperatorToken: createSaleSyncTokenReader(operatorSessionManager, operatorEnvelopeHolder),
    ...saleSyncDevicePath.client,
    // RT-15 S1 / RTV-103: a 200/201 without a usable saleRef — not proof of a
    // capture, so the sale stays queued and is sent again. Logs the opaque externalId + a closed-set
    // reason only (never the body or the rejected value; P7).
    onSaleRefUnavailable: ({ externalId, reason }) => {
      mainLogger.warn({ external_id: externalId, reason }, 'sale_sync:sale_ref_unavailable');
    },
  });
  // RT-79 tenders and RT-540 receipt cut-offs (RT-1379, RT-1377 decision O-1 option B): the
  // one row `bootstrap/capture-cutover.ts` recorded right after the migrations, read back here.
  // Only sales finalized at/after each instant carry `tenders` / `receipt`. The instant is
  // later than every sale that existed at the first start of this build and never moves, so a
  // retry always rebuilds the same body under the same Idempotency-Key (a changed body is a
  // 409). `POS_PULSE_FEATURE_SALE_TENDERS_SINCE` / `..._RECEIPT_SINCE` only seed that first
  // write. No row (the boot write failed) = both off, with a warning.
  const { tendersSince, receiptSince } = readEngineCutoffs(db, mainLogger);
  // RT-363 (G1): one tender per line with tenderRef/sequence. The row recorded once on opt-in
  // (migration 0066, `tender-refs-cutoff.ts`); no row = off. It needs `tendersSince` on as well.
  const tenderRefsSince = readTenderRefsSince(db, mainLogger);
  // RT-221: the drain (and the pending / held counts) is scoped to the
  // CURRENT pairing's terminal_id, read live from the pairing status each
  // tick. After a re-pair, the earlier pairing's queued sales are held —
  // never replayed under the new device identity (RT-138 L6). Unpaired /
  // invalid → nothing is eligible.
  const resolveSaleSyncTerminalId = createCurrentTerminalResolver(() => pairingStore.getStatus());
  // RT-225 step 3 — support-only repair: with
  // POS_PULSE_SUPPORT_RESET_CASHIER_CLAIM_REFUSED=1, this terminal's sales
  // dead-lettered as `cashier_claim_refused` go back to pending before the
  // drain's first tick, so they are re-sent (with `admissionCheckAt` where it
  // applies). Unset = nothing. Logs a count only (P7); never throws.
  resetCashierClaimRefusedOnStart({
    requested: isCashierClaimRefusedResetRequested(process.env[CASHIER_CLAIM_REFUSED_RESET_ENV]),
    stateRepo: saleSyncStateRepo,
    scope: {
      tenantId: pairingStatus.tenant_id,
      branchId: pairingStatus.branch_id,
      terminalId: pairingStore.getCurrentTerminalId(),
    },
    now: new Date().toISOString(),
    logger: mainLogger,
  });
  // RT-906 (RT-905 decision): a discount held for a missing approver role is
  // released once its approver's PIN record has a role (written by
  // `refreshRole` at that manager's online sign-in). Each drain tick freezes
  // the role into `sale_discount_role_resolutions` before the first POST, with
  // a local audit event on the same handle. Logs the opaque sale id only (P7).
  const discountRoleAudit = new AuditEmitter(bindAuditEventsStoreDb(db));
  const discountRoles = createDiscountRoleResolver({
    db,
    emit: (event) => {
      discountRoleAudit.emit(event);
      mainLogger.info({ sale_id: event.payload['sale_id'] }, 'sale_sync:discount_role_resolved');
    },
    now: () => new Date().toISOString(),
    newEventId: randomUUID,
  });
  // RT-198: the shutdown latch, read by the engine (`isStopped`) and set by the
  // worker stop below, synchronously, before the DB handle closes.
  let saleSyncStopped = false;
  const saleSyncEngine = createSaleSyncEngine({
    client: saleSyncClient,
    tendersSince,
    receiptSince,
    tenderRefsSince,
    stateRepo: saleSyncStateRepo,
    salesRepo,
    tenantId: pairingStatus.tenant_id,
    branchId: pairingStatus.branch_id,
    resolveTerminalId: resolveSaleSyncTerminalId,
    // RT-1636: the sale's event sequence number while the device-sequence gate is open.
    deviceSeqFor: (saleId: string) =>
      deviceSeqToSend(db, pairingStore.getCurrentTerminalId(), 'sale', saleId),
    getOperatorToken: createSaleSyncTokenReader(operatorSessionManager, operatorEnvelopeHolder),
    ...saleSyncDevicePath.engine,
    isSaleHeldForReconcile,
    now: () => new Date().toISOString(),
    // Exponential backoff: 1s base, capped at 5 min.
    backoff: { ...SALE_SYNC_BACKOFF_POLICY },
    onDeadLetter: (saleId: string, reason?: string) => {
      mainLogger.warn({ sale_id: saleId, reason }, 'sale_sync:dead_letter');
    },
    // RT-15 S1: a capture answer's saleRef differed from the stored one; the
    // stored one is kept. Only the opaque externalId is logged (P7).
    onSaleRefMismatch: ({ externalId }) => {
      mainLogger.warn({ external_id: externalId }, 'sale_sync:sale_ref_mismatch');
    },
    // RT-190: a capture 409 — the server holds a different sale for this
    // provenance. Dead-lettered (`payload_divergence`), never retried. Only
    // the opaque externalId + the closed-set error code are logged (P7).
    onPayloadDivergence: ({ externalId, errorCode }) => {
      mainLogger.warn(
        { external_id: externalId, error_code: errorCode },
        'sale_sync:payload_divergence',
      );
    },
    // RT-224: the drain is paused while it holds no sale credential at all, or
    // no envelope while envelope-routed sales are due. Log it once per transition — the
    // closed-set `sale_sync:paused_no_operator_credential` and its resume
    // line — with { reason, pending } only (P7).
    onPauseTransition: (event) => {
      logSaleSyncPauseTransition(mainLogger, event);
    },
    isStopped: () => saleSyncStopped,
    // RT-856 / RT-858: the capture sends the line discount, so discounted sales
    // drain; one with no recorded approver role stays held. Not an env var.
    discountCaptureSupported: SALE_DISCOUNT_CAPTURE_SUPPORTED,
    discountRoles,
  });

  // Read-only status surface for the renderer (counts + last-success + the
  // RT-224 closed-set paused reason; no token/PII/raw body crosses the
  // bridge). No write/trigger handler.
  registerSalesSyncHandlers(guardedIpcMain, {
    readStatus: createSaleSyncStatusReader({
      stateRepo: saleSyncStateRepo,
      tenantId: pairingStatus.tenant_id,
      branchId: pairingStatus.branch_id,
      resolveTerminalId: resolveSaleSyncTerminalId,
      pausedReason: () => saleSyncEngine.pausedReason(),
      discountCaptureSupported: SALE_DISCOUNT_CAPTURE_SUPPORTED,
    }),
  });
  // RT-603 — the terminal status sync axis reads the same queue (sales only,
  // D-6-4). The publisher's stop (before the DB closes) unbinds it, so a late
  // `terminalStatus:get` reads the empty axis rather than a closed DB.
  terminalStatusPublisher.setSyncReader(
    createTerminalSyncAggregateReader({
      stateRepo: saleSyncStateRepo,
      tenantId: pairingStatus.tenant_id,
      branchId: pairingStatus.branch_id,
      resolveTerminalId: resolveSaleSyncTerminalId,
      pausedReason: () => saleSyncEngine.pausedReason(),
      // RT-887: held discounted sales are neither "sending" nor ageing.
      discountCaptureSupported: SALE_DISCOUNT_CAPTURE_SUPPORTED,
    }),
  );

  // Background drain on an interval. Single-flight in the engine coalesces
  // overlapping ticks; the interval is cleared and the engine latched stopped
  // on quit (closeDbHandle), so a send in flight writes nothing locally.
  const SALE_SYNC_INTERVAL_MS = 5_000;
  const stopSaleSync = scheduleSaleSync({
    engine: saleSyncEngine,
    latchStopped: () => {
      saleSyncStopped = true;
    },
    intervalMs: SALE_SYNC_INTERVAL_MS,
    drainTimeoutMs: SALE_SYNC_DRAIN_TIMEOUT_MS,
    logger: mainLogger,
  });
  // Synchronous like every worker stop: the latch makes the DB close safe
  // right after; the drain promise is not awaited here.
  workerRegistry.register('sale-sync interval', () => {
    void stopSaleSync();
  });

  // RT-1231 — the RT-160 D-2 audit upload rides the same paired-only sync
  // lifecycle, on its own timer and stop (device attestation in the body).
  startAuditSync(auditSyncDepsOf(deps), pairingStatus);
  mainLogger.info({ terminal_id: pairingStatus.terminal_id }, 'sale_sync_engine:started');
}
