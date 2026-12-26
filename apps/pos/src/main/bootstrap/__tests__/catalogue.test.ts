import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    productRepo: {
      marker: 'product-repo',
      countByTenant: vi.fn((tenantId: string) => `count:${tenantId}`),
      countBarcodesByTenant: vi.fn((tenantId: string) => `barcodes:${tenantId}`),
    },
    syncStateRepo: {
      marker: 'sync-state-repo',
      read: vi.fn((tenantId: string) => `sync:${tenantId}`),
    },
    bridge: { marker: 'bridge' },
    client: { fetchSnapshot: vi.fn(), fetchDeltas: vi.fn() },
    writer: { marker: 'writer' },
    driver: { marker: 'driver', start: vi.fn(), stop: vi.fn(), runTickOnce: vi.fn() },
    observedFetch: { marker: 'observed-fetch' },
    createProductRepo: vi.fn(),
    createCatalogueSyncStateRepo: vi.fn(),
    createCatalogueBridge: vi.fn(),
    registerCatalogueHandlers: vi.fn(),
    createReadDownClient: vi.fn(),
    createReadDownWriter: vi.fn(),
    createReadDownDriver: vi.fn(),
    withDeviceAuthObservation: vi.fn(),
    resolveApiBaseUrl: vi.fn(),
  };
});

vi.mock('../../catalogue/product-repo.js', () => ({ createProductRepo: m.createProductRepo }));
vi.mock('../../catalogue/catalogue-sync-state-repo.js', () => ({
  createCatalogueSyncStateRepo: m.createCatalogueSyncStateRepo,
}));
vi.mock('../../catalogue/catalogue-bridge.js', () => ({
  createCatalogueBridge: m.createCatalogueBridge,
}));
vi.mock('../../ipc/catalogue.js', () => ({
  registerCatalogueHandlers: m.registerCatalogueHandlers,
}));
vi.mock('../../catalogue/read-down/read-down-client.js', () => ({
  createReadDownClient: m.createReadDownClient,
}));
vi.mock('../../catalogue/read-down/read-down-writer.js', () => ({
  createReadDownWriter: m.createReadDownWriter,
}));
vi.mock('../../catalogue/read-down/read-down-driver.js', () => ({
  createReadDownDriver: m.createReadDownDriver,
}));
vi.mock('../../pairing/device-auth-detector.js', () => ({
  withDeviceAuthObservation: m.withDeviceAuthObservation,
}));
vi.mock('../env.js', () => ({ resolveApiBaseUrl: m.resolveApiBaseUrl }));
// RT-1339: the Offer Pack read-down rides this wiring; it has its own test (`offers.test.ts`).
vi.mock('../offers.js', () => ({
  registerOffers: vi.fn(() => {
    m.calls.push('registerOffers');
  }),
}));
// RTV-20 B4: the price list download has its own test (`pricing-stream.test.ts`).
const registerPricingStream = vi.hoisted(() => vi.fn());
const PRICE_LIST = vi.hoisted(() => ({
  status: vi.fn((tenantId: string) => `status:${tenantId}`),
  authority: vi.fn((): string => 'pricing'),
}));
vi.mock('../pricing-stream.js', () => ({
  registerPricingStream,
  createPriceList: vi.fn(() => PRICE_LIST),
  PRICING_STREAM_READY: false,
}));
// RTV-20 B4: the trusted clock wiring has its own test (`trusted-clock.test.ts`).
const registerTrustedClock = vi.hoisted(() => vi.fn());
vi.mock('../trusted-clock.js', () => ({ registerTrustedClock }));
// RT-1578: the store-availability cache rides this wiring too; it has its own test (`availability.test.ts`).
vi.mock('../availability.js', () => ({ registerAvailability: vi.fn() }));
// RT-454 S2: the inventory safety feed rides this wiring too; its service has its own tests.
vi.mock('../inventory-safety.js', () => ({ registerInventorySafety: vi.fn() }));
// RT-454 S3: the tracked-lines bridge rides this wiring too; it has its own test.
vi.mock('../tracked-lines.js', () => ({ registerTrackedLines: vi.fn() }));
// RT-1490: the unknown-item capture has its own test (`unknown-item-capture.test.ts`).
const reportUnknown = vi.hoisted(() => vi.fn());
const registerUnknownItemCapture = vi.hoisted(() => vi.fn());
vi.mock('../unknown-item-capture.js', () => ({ registerUnknownItemCapture }));
// RT-1836: the lost-demand capture has its own test (`lost-demand-capture.test.ts`).
const registerLostDemandCapture = vi.hoisted(() => vi.fn());
vi.mock('../lost-demand-capture.js', () => ({ registerLostDemandCapture }));

import type { AuditEvent } from '../../../shared/audit/event-shape.js';
import { AuditEmitter } from '../../audit/audit-emitter.js';
import { setBakedLaneConfig } from '../../config/lane-config.js';
import { priceChecks } from '../../pricing/price-checks.js';
import { trustedClock } from '../../trusted-clock/runtime.js';
import type { ServerReading } from '../../trusted-clock/trusted-clock.js';
import { registerCatalogue } from '../catalogue.js';
import type { CatalogueDeps } from '../catalogue.js';

/**
 * RT-893 extraction 3 — the catalogue IPC and read-down wiring moved verbatim out of
 * `main/index.ts`. `index.ts` cannot be imported under vitest (it runs `app.whenReady()` at module
 * load), so the moved wiring is pinned here directly, with every collaborator replaced by a
 * recording fake. The order of the recorded calls is the boot order the inline code had.
 */
const PAIRED = {
  kind: 'paired',
  tenant_id: 'tenant-1',
  branch_id: 'branch-1',
  terminal_id: 'terminal-1',
} as const;
const UNPAIRED = { kind: 'unpaired' } as const;
const SAFE_STORAGE = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text),
  decryptString: (sealed: Buffer) => sealed.toString(),
};
const POWER_MONITOR = { on: vi.fn(), removeListener: vi.fn() };

type Starter = (terminal: { tenant_id: string; branch_id: string; terminal_id: string }) => void;

interface Harness {
  deps: CatalogueDeps;
  latchStarters: Map<string, Starter>;
  notifyPaired: ReturnType<typeof vi.fn>;
  workerRegister: ReturnType<typeof vi.fn>;
  getCurrent: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  backendFetch: ReturnType<typeof vi.fn>;
  detector: { observe: ReturnType<typeof vi.fn> };
  readToken: ReturnType<typeof vi.fn>;
  db: object;
}

function makeHarness(status: unknown, runStartersOnRegister = false): Harness {
  const latchStarters = new Map<string, Starter>();
  const notifyPaired = vi.fn(() => {
    m.calls.push('notifyPaired');
  });
  const workerRegister = vi.fn();
  const getCurrent = vi.fn((): unknown => null);
  const info = vi.fn();
  const warn = vi.fn();
  const backendFetch = vi.fn();
  const detector = { observe: vi.fn() };
  const readToken = vi.fn((): Promise<string | null> => Promise.resolve('device-token'));
  const db = { marker: 'db' };
  const deps = {
    guardedIpcMain: { handle: vi.fn() },
    db,
    pairingStore: {
      getStatus: vi.fn(() => {
        m.calls.push('getStatus');
        return Promise.resolve(status);
      }),
    },
    pairedWorkersLatch: {
      register: vi.fn((name: string, start: Starter) => {
        m.calls.push(`latch.register:${name}`);
        latchStarters.set(name, start);
        if (runStartersOnRegister && status && (status as { kind: string }).kind === 'paired') {
          start(PAIRED);
        }
      }),
      notifyPaired,
    },
    operatorSessionManager: { getCurrent },
    workerRegistry: { register: workerRegister },
    mainLogger: { info, warn },
    backendFetch,
    deviceAuthDetector: detector,
    readSendableDeviceToken: readToken,
  } as unknown as CatalogueDeps;
  return {
    deps,
    latchStarters,
    notifyPaired,
    workerRegister,
    getCurrent,
    info,
    warn,
    backendFetch,
    detector,
    readToken,
    db,
  };
}

function bridgeDeps(): {
  getCurrentSession: () => unknown;
  productRepo: unknown;
  freshness: {
    readSyncState: (t: string) => unknown;
    countProducts: (t: string) => unknown;
    countBarcodes: (t: string) => unknown;
  };
  getReadDownDriver: () => unknown;
} {
  return callArg(m.createCatalogueBridge, 0) as ReturnType<typeof bridgeDeps>;
}

function callArg(fn: { mock: { calls: unknown[][] } }, index: number): unknown {
  const call = fn.mock.calls[0];
  if (call === undefined) throw new Error('expected the mock to have been called');
  return call[index];
}

function starterOf(h: Harness): Starter {
  const starter = h.latchStarters.get('read-down driver');
  if (starter === undefined) throw new Error('read-down starter was not registered');
  return starter;
}

afterEach(() => {
  vi.restoreAllMocks();
  setBakedLaneConfig(null);
});

beforeEach(() => {
  m.calls.length = 0;
  for (const fn of [
    m.createProductRepo,
    m.createCatalogueSyncStateRepo,
    m.createCatalogueBridge,
    m.registerCatalogueHandlers,
    m.createReadDownClient,
    m.createReadDownWriter,
    m.createReadDownDriver,
    m.withDeviceAuthObservation,
    m.resolveApiBaseUrl,
    m.productRepo.countByTenant,
    m.productRepo.countBarcodesByTenant,
    m.syncStateRepo.read,
    m.driver.start,
    m.driver.stop,
    m.driver.runTickOnce,
    registerPricingStream,
  ]) {
    fn.mockClear();
  }
  m.createProductRepo.mockImplementation(() => {
    m.calls.push('createProductRepo');
    return m.productRepo;
  });
  m.createCatalogueSyncStateRepo.mockImplementation(() => {
    m.calls.push('createCatalogueSyncStateRepo');
    return m.syncStateRepo;
  });
  m.resolveApiBaseUrl.mockImplementation(() => {
    m.calls.push('resolveApiBaseUrl');
    return 'https://api.example.test';
  });
  m.createCatalogueBridge.mockImplementation(() => {
    m.calls.push('createCatalogueBridge');
    return m.bridge;
  });
  m.registerCatalogueHandlers.mockImplementation(() => {
    m.calls.push('registerCatalogueHandlers');
  });
  m.createReadDownClient.mockReturnValue(m.client);
  m.createReadDownWriter.mockReturnValue(m.writer);
  m.createReadDownDriver.mockReturnValue(m.driver);
  m.withDeviceAuthObservation.mockReturnValue(m.observedFetch);
  registerTrustedClock.mockImplementation(() => {
    m.calls.push('registerTrustedClock');
  });
  m.driver.start.mockImplementation(() => {
    m.calls.push('driver.start');
  });
});

describe('registerCatalogue (RT-893 extraction 3)', () => {
  it('keeps the inline boot order on a paired boot', async () => {
    const h = makeHarness(PAIRED, true);
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    // Repos and base URL first, then the pairing read and latch notification, then the bridge and
    // its IPC handlers, and only then the paired-only starter (which runs at once when paired).
    expect(m.calls).toEqual([
      'registerTrustedClock',
      'createProductRepo',
      'createCatalogueSyncStateRepo',
      'resolveApiBaseUrl',
      'getStatus',
      'notifyPaired',
      'createCatalogueBridge',
      'registerCatalogueHandlers',
      'latch.register:read-down driver',
      'driver.start',
      'registerOffers',
    ]);
    expect(registerPricingStream).toHaveBeenCalledWith(h.deps, expect.any(Function));
    expect(registerTrustedClock).toHaveBeenCalledWith(
      expect.objectContaining({
        db: h.db,
        safeStorage: SAFE_STORAGE,
        powerMonitor: POWER_MONITOR,
      }),
    );
  });

  it('notifies the latch with the boot pairing scope and returns it', async () => {
    const h = makeHarness(PAIRED);
    const wiring = await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    expect(h.notifyPaired).toHaveBeenCalledTimes(1);
    expect(h.notifyPaired).toHaveBeenCalledWith({
      tenant_id: 'tenant-1',
      branch_id: 'branch-1',
      terminal_id: 'terminal-1',
    });
    expect(wiring).toEqual({ bootPairing: PAIRED });
    expect(h.info).not.toHaveBeenCalledWith('read_down_driver:skipped_unpaired');
  });

  it('does not notify the latch on an unpaired boot, logs the skip and returns the status', async () => {
    const h = makeHarness(UNPAIRED);
    const wiring = await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    expect(h.notifyPaired).not.toHaveBeenCalled();
    expect(h.info).toHaveBeenCalledWith('read_down_driver:skipped_unpaired');
    expect(wiring.bootPairing).toBe(UNPAIRED);
    // The starter is still registered; it runs when the in-process pairing completes.
    expect(h.latchStarters.has('read-down driver')).toBe(true);
    expect(m.createReadDownDriver).not.toHaveBeenCalled();
  });

  it('registers the catalogue handlers on the guarded ipcMain with the bridge', async () => {
    const h = makeHarness(UNPAIRED);
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    expect(m.registerCatalogueHandlers).toHaveBeenCalledWith(h.deps.guardedIpcMain, {
      bridge: m.bridge,
    });
    expect(m.createProductRepo).toHaveBeenCalledWith(h.db, PRICE_LIST);
    expect(m.createCatalogueSyncStateRepo).toHaveBeenCalledWith(h.db);
  });

  it('adapts the operator session to the catalogue projection (id becomes operator_session_id)', async () => {
    const h = makeHarness(UNPAIRED);
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    const { getCurrentSession } = bridgeDeps();
    expect(getCurrentSession()).toBeNull();
    h.getCurrent.mockReturnValue({
      id: 'sess-1',
      role: 'manager',
      operator_id: 'op-1',
      tenant_id: 'tenant-1',
      branch_id: 'branch-1',
      display_name: 'not projected',
    });
    expect(getCurrentSession()).toEqual({
      role: 'manager',
      operator_id: 'op-1',
      operator_session_id: 'sess-1',
      tenant_id: 'tenant-1',
      branch_id: 'branch-1',
    });
  });

  it('wires the unknown-item capture with the same deps and gives its hook to the bridge (RT-1490)', async () => {
    registerUnknownItemCapture.mockReturnValue(reportUnknown);
    const h = makeHarness(UNPAIRED);
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    expect(registerUnknownItemCapture).toHaveBeenCalledWith(h.deps);
    expect(
      (callArg(m.createCatalogueBridge, 0) as { onBarcodeNotFound: unknown }).onBarcodeNotFound,
    ).toBe(reportUnknown);
  });

  it('wires the lost-demand capture with the same deps (RT-1836)', async () => {
    const h = makeHarness(UNPAIRED);
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    expect(registerLostDemandCapture).toHaveBeenCalledWith(h.deps);
  });

  it('gives the bridge the product repo and tenant-scoped freshness reads', async () => {
    const h = makeHarness(UNPAIRED);
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    const bridge = bridgeDeps();
    expect(bridge.productRepo).toBe(m.productRepo);
    expect(bridge.freshness.readSyncState('t1')).toBe('sync:t1');
    expect(bridge.freshness.countProducts('t1')).toBe('count:t1');
    expect(bridge.freshness.countBarcodes('t1')).toBe('barcodes:t1');
  });

  it("gives the bridge the till's own price list, checks, clock, session and terminal (RTV-20)", async () => {
    const NOW = Date.parse('2026-12-24T12:00:00.000Z');
    const reading = (serverMs: number, mono: number): ServerReading => ({
      serverMs,
      monoAtStartMs: mono,
      monoAtReceiptMs: mono,
      wallAtReceiptMs: NOW,
      fromPriceCheck: true,
    });
    vi.spyOn(trustedClock, 'elapsedSince').mockReturnValue(0);
    const answers = [reading(NOW, 1_000), reading(NOW + 5, 1_005)];
    vi.spyOn(trustedClock, 'refused').mockImplementation(() => answers.shift() ?? null);
    vi.spyOn(trustedClock, 'read').mockReturnValue({
      state: 'unverified',
      lowerMs: NOW + 86_400_000,
      upperMs: NOW + 86_400_000,
      untrustedEpisode: 1,
    });
    const accept = vi.spyOn(trustedClock, 'acceptRefused').mockImplementation((_reading, save) => {
      save(() => undefined);
      return true;
    });
    const fresh = vi.spyOn(priceChecks, 'fresh').mockResolvedValue(undefined);
    const afresh = vi.spyOn(priceChecks, 'afresh').mockReturnValue(undefined);
    const emit = vi.spyOn(AuditEmitter.prototype, 'emit').mockReturnValue(undefined);
    const run = vi.fn();
    const h = makeHarness(UNPAIRED);
    Object.assign(h.db, { transaction: (fn: () => void) => fn, prepare: () => ({ run }) });
    Object.assign(h.deps.pairingStore, { getCurrentTerminalId: () => 'terminal-1' });
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    const bridge = callArg(m.createCatalogueBridge, 0) as {
      pricingStatus: (tenantId: string) => unknown;
      onRefresh: () => void;
      repairPriceClock: (seen: unknown) => Promise<unknown>;
    };

    expect(bridge.pricingStatus('t1')).toBe('status:t1');
    bridge.onRefresh();
    expect(afresh).toHaveBeenCalledTimes(1);

    const seen = {
      till_at: new Date(NOW + 86_400_000).toISOString(),
      server_at: new Date(NOW).toISOString(),
    };
    const session = { id: 'sess-1', operator_id: 'op-1', tenant_id: 't1', lock_state: 'active' };
    h.getCurrent.mockReturnValue({ ...session, role: 'cashier' });
    expect(await bridge.repairPriceClock(seen)).toEqual({ kind: 'refused', reason: 'not_allowed' });
    expect(fresh).not.toHaveBeenCalled();

    h.getCurrent.mockReturnValue({ ...session, role: 'manager' });
    expect(await bridge.repairPriceClock(seen)).toEqual({ kind: 'ok' });
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(PRICE_LIST.authority).toHaveBeenCalledWith('t1');
    expect(accept).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining<Partial<AuditEvent>>({
        action_category: 'terminal.trusted_clock.repaired',
        originating_terminal_id: 'terminal-1',
        acting_operator_id: 'op-1',
      }),
    );
  });

  it('resolves the read-down driver lazily: undefined until the paired starter has run', async () => {
    const h = makeHarness(UNPAIRED);
    await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
    const { getReadDownDriver } = bridgeDeps();
    expect(getReadDownDriver()).toBeUndefined();
    starterOf(h)(PAIRED);
    expect(getReadDownDriver()).toBe(m.driver);
  });

  describe('the paired-only read-down starter', () => {
    async function runStarter(h: Harness): Promise<void> {
      await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
      starterOf(h)(PAIRED);
    }

    it('builds the client on the device-401-observed fetch tagged read_down, with the sendable token reader', async () => {
      const h = makeHarness(UNPAIRED);
      await runStarter(h);
      expect(m.withDeviceAuthObservation).toHaveBeenCalledWith(h.backendFetch, h.detector, {
        source: 'read_down',
        baseUrl: 'https://api.example.test',
      });
      expect(m.createReadDownClient).toHaveBeenCalledWith({
        baseUrl: 'https://api.example.test',
        fetch: m.observedFetch,
        getDeviceToken: h.readToken,
        pricingCapable: false,
      });
    });

    it('logs why a tick failed and lets the pricing stream start one', async () => {
      const h = makeHarness(UNPAIRED);
      await registerCatalogue(h.deps, SAFE_STORAGE, POWER_MONITOR);
      const refresh = callArg(registerPricingStream, 1) as () => void;
      refresh(); // not paired: there is nothing to refresh
      expect(m.driver.runTickOnce).not.toHaveBeenCalled();
      starterOf(h)(PAIRED);
      refresh();
      expect(m.driver.runTickOnce).toHaveBeenCalledTimes(1);

      const { onFailure } = callArg(m.createReadDownDriver, 0) as {
        onFailure: (category: string) => void;
      };
      onFailure('price-list-pending');
      expect(h.warn).toHaveBeenCalledWith(
        { category: 'price-list-pending' },
        'read_down_driver:tick_failed',
      );
    });

    it('resolves the API base URL once, before the starter runs', async () => {
      const h = makeHarness(UNPAIRED);
      await runStarter(h);
      expect(m.resolveApiBaseUrl).toHaveBeenCalledTimes(1);
    });

    it('gives pilot builds a snapshot-only client even when the HTTP client supports deltas', async () => {
      setBakedLaneConfig({ lane: 'pilot' });
      await runStarter(makeHarness(UNPAIRED));

      const { client } = callArg(m.createReadDownDriver, 0) as {
        client: { fetchSnapshot: () => unknown };
      };
      expect(client).not.toHaveProperty('fetchDeltas');
      client.fetchSnapshot();
      expect(m.client.fetchSnapshot).toHaveBeenCalledTimes(1);
    });

    it('builds the driver with the device-principal scope, an hourly cadence and an ISO clock', async () => {
      const h = makeHarness(UNPAIRED);
      await runStarter(h);
      expect(m.createReadDownWriter).toHaveBeenCalledWith({
        db: h.db,
        syncStateRepo: m.syncStateRepo,
      });
      const driverDeps = callArg(m.createReadDownDriver, 0) as {
        client: unknown;
        writer: unknown;
        tenantId: string;
        branchId: string;
        now: () => string;
        tickIntervalMs: number;
      };
      expect(driverDeps.client).toBe(m.client);
      expect(driverDeps.writer).toBe(m.writer);
      expect(driverDeps.tenantId).toBe('tenant-1');
      expect(driverDeps.branchId).toBe('branch-1');
      expect(driverDeps.tickIntervalMs).toBe(3_600_000);
      expect(driverDeps.now()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it('starts the driver, registers its stop with the worker registry and logs the start', async () => {
      const h = makeHarness(UNPAIRED);
      await runStarter(h);
      expect(m.driver.start).toHaveBeenCalledTimes(1);
      expect(h.workerRegister).toHaveBeenCalledTimes(1);
      expect(callArg(h.workerRegister, 0)).toBe('read-down driver');
      expect(m.driver.stop).not.toHaveBeenCalled();
      (callArg(h.workerRegister, 1) as () => void)();
      expect(m.driver.stop).toHaveBeenCalledTimes(1);
      expect(h.info).toHaveBeenCalledWith({ tenant_id: 'tenant-1' }, 'read_down_driver:started');
    });
  });
});
