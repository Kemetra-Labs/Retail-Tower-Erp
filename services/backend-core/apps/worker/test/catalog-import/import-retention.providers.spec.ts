/**
 * RT-1711 — the catalogue import retention sweep's provider cluster (catalog/catalog-import/import-retention.providers.ts)
 * builds on its own, from the two things the composition root gives it (AuditDbPool and WORKER_FACTORY), without
 * booting any other cluster. And WorkerModule, which spreads it, keeps the same provider and export tokens in the same
 * order, with one processor instance shared by the worker.
 */
import "reflect-metadata";

import { Test } from "@nestjs/testing";
import type { Pool } from "pg";

import { ImportRetentionProcessor } from "../../src/catalog/catalog-import/import-retention.processor";
import {
  IMPORT_RETENTION_PROVIDERS,
  importRetentionProcessorProviderFactory,
} from "../../src/catalog/catalog-import/import-retention.providers";
import {
  NoOpImportRetentionRepository,
  PgImportRetentionRepository,
} from "../../src/catalog/catalog-import/import-retention.repository";
import { ImportRetentionScheduler } from "../../src/catalog/catalog-import/import-retention.scheduler";
import { ImportRetentionWorker } from "../../src/catalog/catalog-import/import-retention.worker";
import { AuditDbPool } from "../../src/common/audit-db-pool";
import type { JobLike, WorkerFactory, WorkerLike } from "../../src/email";
import { WorkerModule } from "../../src/worker.module";

type Handler = (job: JobLike) => Promise<void>;

function fakeWorkerFactory(): WorkerFactory & { created: string[] } {
  const created: string[] = [];
  return {
    created,
    create(queueName: string, _handler: Handler): WorkerLike {
      created.push(queueName);
      return { on: () => undefined, close: async () => undefined };
    },
  } as unknown as WorkerFactory & { created: string[] };
}

const ENV_KEYS = ["NODE_ENV", "REDIS_URL", "DATABASE_URL"] as const;
let savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/**
 * WorkerModule's provider and export tokens, in order, as they were before the extraction (read from the module's
 * metadata at the RT-1551 tip and again after RT-1711: identical).
 */
const PROVIDER_TOKENS = [
  "EMAIL_CONFIG",
  "EMAIL_ADAPTER",
  "EMAIL_CONSOLE_BASE_URL",
  "EmailProcessor",
  "WORKER_FACTORY",
  "EmailWorker",
  "AuditDbPool",
  "PG_POOL",
  "WorkerDatabaseRoleVerifier",
  "AUDIT_DB",
  "AuditFanoutProcessor",
  "AuditWorker",
  "SaleSyncDeadletterProducer",
  "SaleProcessingProcessor",
  "SaleWorker",
  "AuditRetentionDbPool",
  "AuditRetentionRoleVerifier",
  "AUDIT_RETENTION_REPO",
  "AuditRetentionProcessor",
  "AuditRetentionWorker",
  "AuditRetentionScheduler",
  "OUTBOX_RETENTION_REPO",
  "OutboxRetentionProcessor",
  "OutboxRetentionWorker",
  "OutboxRetentionScheduler",
  "StockRunSweepProcessor",
  "StockRunSweepWorker",
  "StockRunSweepScheduler",
  "SaleRedriveProcessor",
  "SaleRedriveWorker",
  "SaleRedriveScheduler",
  "ReplayPurgeProcessor",
  "ReplayPurgeWorker",
  "ReplayPurgeScheduler",
  "ImportRetentionProcessor",
  "ImportRetentionWorker",
  "ImportRetentionScheduler",
  "SyncFailureAlertDbPool",
  "SyncFailureAlertRoleVerifier",
  "SyncFailureAlertProcessor",
  "SyncFailureAlertWorker",
  "SyncFailureAlertScheduler",
  "ReservationSweepProcessor",
  "ReservationSweepWorker",
  "ReservationSweepScheduler",
  "ProvisioningSweepProcessor",
  "ProvisioningSweepWorker",
  "ProvisioningSweepScheduler",
  "RedisSupportNoticeHeartbeat",
  "SupportNoticeProcessor",
  "SupportNoticeWorker",
  "SupportNoticeScheduler",
  "MorningBriefingProcessor",
  "MorningBriefingWorker",
  "MorningBriefingScheduler",
  "OUTBOX_DRAINER",
  "OutboxDrainerRunner",
  "WorkerDbPoolGaugeRegistrar",
  "QueueLagGaugeRegistrar",
  "OUTBOX_PENDING_ROWS",
  "OutboxPendingGaugeRegistrar",
];

const EXPORT_TOKENS = [
  "EmailWorker",
  "EmailProcessor",
  "AuditWorker",
  "AuditFanoutProcessor",
  "SaleWorker",
  "SaleProcessingProcessor",
  "AuditRetentionWorker",
  "AuditRetentionProcessor",
  "OutboxRetentionWorker",
  "OutboxRetentionProcessor",
  "StockRunSweepWorker",
  "StockRunSweepProcessor",
  "SaleRedriveWorker",
  "SaleRedriveProcessor",
  "ReplayPurgeWorker",
  "ReplayPurgeProcessor",
  "ImportRetentionWorker",
  "ImportRetentionProcessor",
  "SyncFailureAlertWorker",
  "SyncFailureAlertProcessor",
  "ReservationSweepWorker",
  "ReservationSweepProcessor",
  "ProvisioningSweepWorker",
  "ProvisioningSweepProcessor",
  "SupportNoticeWorker",
  "MorningBriefingWorker",
  "OUTBOX_DRAINER",
  "OutboxDrainerRunner",
  "WorkerDbPoolGaugeRegistrar",
  "QueueLagGaugeRegistrar",
  "OutboxPendingGaugeRegistrar",
];

describe("RT-1711 import retention provider cluster", () => {
  it("builds alone from AuditDbPool and WORKER_FACTORY, with no other worker provider", async () => {
    const factory = fakeWorkerFactory();
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: AuditDbPool, useValue: new AuditDbPool(null) },
        { provide: "WORKER_FACTORY", useValue: factory },
        ...IMPORT_RETENTION_PROVIDERS,
      ],
    }).compile();

    const processor = moduleRef.get(ImportRetentionProcessor);
    expect(processor).toBeInstanceOf(ImportRetentionProcessor);
    expect((processor as unknown as { repo: unknown }).repo).toBeInstanceOf(NoOpImportRetentionRepository);
    const worker = moduleRef.get(ImportRetentionWorker);
    expect((worker as unknown as { processor: unknown }).processor).toBe(processor);
    worker.start();
    expect(factory.created).toEqual(["catalog-import-retention"]);
    await worker.close();
    expect(moduleRef.get(ImportRetentionScheduler)).toBeInstanceOf(ImportRetentionScheduler);
    await moduleRef.close();
  });

  it("the factory still picks the Pg repository when the shared pool exists", () => {
    const fakePool = { end: async (): Promise<void> => undefined } as unknown as Pool;
    const processor = importRetentionProcessorProviderFactory(new AuditDbPool(fakePool));
    expect((processor as unknown as { repo: unknown }).repo).toBeInstanceOf(PgImportRetentionRepository);
  });

  it("lists the processor, worker and scheduler in their old registration order", () => {
    const tokens = IMPORT_RETENTION_PROVIDERS.map((p) => (typeof p === "function" ? p : (p as { provide: unknown }).provide));
    expect(tokens).toEqual([ImportRetentionProcessor, ImportRetentionWorker, ImportRetentionScheduler]);
  });
});

describe("RT-1711 WorkerModule composition root", () => {
  const tokenName = (p: unknown): string => {
    // A provider object carries its token in `provide`; a class or a raw string/symbol token is the token itself.
    const token = typeof p === "object" && p !== null && "provide" in p ? (p as { provide: unknown }).provide : p;
    return typeof token === "function" ? token.name : String(token);
  };

  it("keeps the same provider and export tokens, in the same order, as before the extraction", () => {
    const providers = (Reflect.getMetadata("providers", WorkerModule) as unknown[]).map(tokenName);
    expect(providers).toEqual(PROVIDER_TOKENS);
    expect(new Set(providers).size).toBe(providers.length);
    expect((Reflect.getMetadata("exports", WorkerModule) as unknown[]).map(tokenName)).toEqual(EXPORT_TOKENS);
  });

  it("one processor instance serves the worker in the full module", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    const worker = moduleRef.get(ImportRetentionWorker);
    expect((worker as unknown as { processor: unknown }).processor).toBe(moduleRef.get(ImportRetentionProcessor));
    await moduleRef.close();
  });
});
