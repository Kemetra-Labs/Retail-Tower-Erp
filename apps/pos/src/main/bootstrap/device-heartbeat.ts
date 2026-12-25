import {
  closeDeviceSeqGate,
  openDeviceSeqGate,
  readDeviceSeqWindow,
} from '../device-health/device-seq.js';
import { createHeartbeatClient } from '../device-health/heartbeat-client.js';
import {
  createSaleQueueReader,
  createUnsettledQueueReader,
  readSchemaHead,
  updaterFacts,
} from '../device-health/heartbeat-facts.js';
import {
  createHeartbeatScheduler,
  type HeartbeatScheduler,
} from '../device-health/heartbeat-scheduler.js';
import { RELEASE_APP_VERSION } from '../observability/build-identity.js';
import type { PairingStore } from '../pairing/store.js';
import { SALE_DISCOUNT_CAPTURE_SUPPORTED } from '../sales-sync/discount-hold.js';
import { createSaleSyncStateRepo } from '../sales-sync/sale-sync-state-repo.js';
import { resolveUpdateConfig } from '../update/update-config.js';
import type { UpdateService } from '../update/update-service.js';
import { bindQuarantineUploadStore } from '../quarantine-upload/quarantine-upload-store.js';
import type { BrandingDeps } from './branding.js';
import { resolveApiBaseUrl } from './env.js';
import { startSaleQuarantineUpload } from './sale-quarantine-upload.js';

/**
 * RTV-101: the running heartbeat, for the shift sync (`bootstrap/shift.ts`), which holds a close
 * until a reply shows that Backend-Core takes it. Null until the terminal is paired.
 */
export interface DeviceHeartbeatRef {
  current: Pick<HeartbeatScheduler, 'lastRevision' | 'requestBeat'> | null;
}

/**
 * What `registerDeviceHeartbeat` closes over from the composition root: the read-down deps the
 * branding worker takes (the database for the sale-sync state and the applied migrations, the
 * latch, the worker registry, the shared fetch, the sendable device token), plus the updater.
 */
export interface DeviceHeartbeatDeps extends Pick<
  BrandingDeps,
  | 'db'
  | 'pairedWorkersLatch'
  | 'workerRegistry'
  | 'mainLogger'
  | 'backendFetch'
  | 'readSendableDeviceToken'
> {
  /** The live terminal id the sale-queue counts are scoped to (RT-221). */
  pairingStore: Pick<PairingStore, 'getCurrentTerminalId'>;
  /** The updater: its state at beat time, and a beat on every state change. */
  updateService: Pick<UpdateService, 'getStatus' | 'onStatusChange'>;
  /** The launch environment (the update channel); defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/**
 * RT-1312 Phase 1 (owner decision P1-D1) — the device heartbeat
 * (`posReportDeviceHeartbeat`), so the till's stranded-sale counts reach the
 * Console. A paired-only worker: it starts when the terminal is paired (at boot,
 * or right after an in-app pairing), beats at once, every 15 minutes, soon after
 * the sale-queue counts change and on every update state change, at most once per
 * 61 s (see `device-health/heartbeat-scheduler.ts`). It sends nothing without a
 * sendable device token (unpaired or revoked), stops with the other workers on
 * quit, and never touches a sale, the sync, a shift or a sign-in (the shift sync
 * reads its last revision and asks for a beat while there is none, RTV-101). The D-6
 * below-minimum banner and shift block are out of scope (RT-328).
 *
 * Returns the ref the heartbeat is assigned to once it starts.
 */
export function registerDeviceHeartbeat(deps: DeviceHeartbeatDeps): DeviceHeartbeatRef {
  const heartbeatRef: DeviceHeartbeatRef = { current: null };
  const { db, pairingStore, mainLogger, updateService } = deps;
  const updateChannel = resolveUpdateConfig(deps.env ?? process.env).channel;

  deps.pairedWorkersLatch.register('device heartbeat', (terminal) => {
    // Read once: migrations only run at start, before any worker.
    const schemaHead = readSchemaHead(db);
    // RT-1312 Phase 3(c): what the till uploaded to the Backend-Core quarantine is no
    // longer counted here (decision P4); the uploader below shares this store.
    const quarantineStore = bindQuarantineUploadStore(db);
    const scope = {
      tenantId: terminal.tenant_id,
      branchId: terminal.branch_id,
      currentTerminalId: () => pairingStore.getCurrentTerminalId(),
    };
    const scheduler = createHeartbeatScheduler({
      readToken: deps.readSendableDeviceToken,
      readFacts: () => ({
        appVersion: RELEASE_APP_VERSION,
        updateChannel,
        ...updaterFacts(updateService.getStatus()),
        schemaHead,
        sourceClockAt: new Date(),
      }),
      readSaleQueue: createSaleQueueReader({
        stateRepo: createSaleSyncStateRepo(db),
        ...scope,
        discountCaptureSupported: SALE_DISCOUNT_CAPTURE_SUPPORTED,
        readUploadedQuarantine: (scope) => quarantineStore.countUploaded(scope),
      }),
      // RT-1635: unsettled voids and returns also move stock once they land, so the Count Cut
      // barrier waits for them; sent only once a reply carries revision 4.
      readVoidQueue: createUnsettledQueueReader({
        db,
        journal: 'sale_void_journal',
        ...scope,
      }),
      readReturnQueue: createUnsettledQueueReader({
        db,
        journal: 'return_journal',
        ...scope,
      }),
      // RT-1636: the current pairing's event-sequence window, and its persisted gate (opened by a
      // reply with revision 5, closed by a 400).
      readDeviceSeq: () => readDeviceSeqWindow(db, scope.currentTerminalId()),
      deviceSeqGate: {
        open: () => {
          openDeviceSeqGate(db, scope.currentTerminalId(), new Date().toISOString());
        },
        close: () => {
          closeDeviceSeqGate(db, scope.currentTerminalId());
        },
      },
      client: createHeartbeatClient({ baseUrl: resolveApiBaseUrl(), fetch: deps.backendFetch }),
      logger: mainLogger,
    });
    scheduler.start();
    heartbeatRef.current = scheduler;
    const unsubscribe = updateService.onStatusChange(() => {
      scheduler.requestBeat();
    });
    // The uploader's gate is this scheduler's last reply: it stays inert until a reply
    // carries `pos_contract_revision` >= `QUARANTINE_UPLOAD_MIN_REVISION`.
    const stopQuarantineUpload = startSaleQuarantineUpload(
      {
        db,
        store: quarantineStore,
        backendFetch: deps.backendFetch,
        readSendableDeviceToken: deps.readSendableDeviceToken,
        pairingStore,
        mainLogger,
      },
      terminal,
      () => scheduler.lastAck()?.posContractRevision ?? null,
    );
    deps.workerRegistry.register('device heartbeat', () => {
      unsubscribe();
      scheduler.stop();
      stopQuarantineUpload();
    });
    mainLogger.info('device_heartbeat:started');
  });
  return heartbeatRef;
}
