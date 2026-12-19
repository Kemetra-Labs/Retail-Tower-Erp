/**
 * RT-1711 — the AI usage reservation sweep (ai-usage/reservation-sweep.providers.ts) and the ERP provisioning sweep
 * (erp-provisioning/provisioning-sweep.providers.ts) provider clusters each build on their own, from the two things
 * the composition root gives them (AuditDbPool and WORKER_FACTORY), without booting any other cluster. WorkerModule,
 * which spreads them, keeps one processor instance per worker. The composition root's provider and export token
 * lists stay pinned by test/catalog-import/import-retention.providers.spec.ts.
 */
import "reflect-metadata";

import { Test } from "@nestjs/testing";
import type { Pool } from "pg";

import { ReservationSweepProcessor } from "../src/ai-usage/reservation-sweep.processor";
import {
  RESERVATION_SWEEP_PROVIDERS,
  reservationSweepProcessorProviderFactory,
} from "../src/ai-usage/reservation-sweep.providers";
import { NoOpReservationSweepRepository, PgReservationSweepRepository } from "../src/ai-usage/reservation-sweep.repository";
import { ReservationSweepScheduler } from "../src/ai-usage/reservation-sweep.scheduler";
import { ReservationSweepWorker } from "../src/ai-usage/reservation-sweep.worker";
import { AuditDbPool } from "../src/common/audit-db-pool";
import type { JobLike, WorkerFactory, WorkerLike } from "../src/email";
import {
  NoOpProvisioningSweepRunner,
  PgProvisioningSweepRunner,
  ProvisioningSweepProcessor,
} from "../src/erp-provisioning/provisioning-sweep.processor";
import {
  PROVISIONING_SWEEP_PROVIDERS,
  provisioningSweepProcessorProviderFactory,
} from "../src/erp-provisioning/provisioning-sweep.providers";
import { ProvisioningSweepScheduler } from "../src/erp-provisioning/provisioning-sweep.scheduler";
import { ProvisioningSweepWorker } from "../src/erp-provisioning/provisioning-sweep.worker";
import { WorkerModule } from "../src/worker.module";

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

const fakePool = { end: async (): Promise<void> => undefined } as unknown as Pool;
const field = (o: unknown, name: string): unknown => (o as Record<string, unknown>)[name];
const tokensOf = (providers: readonly unknown[]): unknown[] =>
  providers.map((p) => (typeof p === "function" ? p : (p as { provide: unknown }).provide));

const CLUSTERS = [
  {
    name: "AI usage reservation sweep",
    providers: RESERVATION_SWEEP_PROVIDERS,
    processor: ReservationSweepProcessor,
    worker: ReservationSweepWorker,
    scheduler: ReservationSweepScheduler,
    queue: "ai-usage-reservation-sweep",
    seam: "repo",
    noOp: NoOpReservationSweepRepository,
    pg: PgReservationSweepRepository,
    factory: (w: AuditDbPool): unknown => reservationSweepProcessorProviderFactory(w),
  },
  {
    name: "ERP provisioning sweep",
    providers: PROVISIONING_SWEEP_PROVIDERS,
    processor: ProvisioningSweepProcessor,
    worker: ProvisioningSweepWorker,
    scheduler: ProvisioningSweepScheduler,
    queue: "erp-provisioning-sweep",
    seam: "runner",
    noOp: NoOpProvisioningSweepRunner,
    pg: PgProvisioningSweepRunner,
    factory: (w: AuditDbPool): unknown => provisioningSweepProcessorProviderFactory(w),
  },
] as const;

describe.each(CLUSTERS)("RT-1711 $name provider cluster", (c) => {
  it("builds alone from AuditDbPool and WORKER_FACTORY, with no other worker provider", async () => {
    const factory = fakeWorkerFactory();
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: AuditDbPool, useValue: new AuditDbPool(null) },
        { provide: "WORKER_FACTORY", useValue: factory },
        ...c.providers,
      ],
    }).compile();

    const processor = moduleRef.get<unknown>(c.processor);
    expect(processor).toBeInstanceOf(c.processor);
    expect(field(processor, c.seam)).toBeInstanceOf(c.noOp);
    const worker = moduleRef.get<ReservationSweepWorker | ProvisioningSweepWorker>(c.worker);
    expect(field(worker, "processor")).toBe(processor);
    worker.start();
    expect(factory.created).toEqual([c.queue]);
    await worker.close();
    expect(moduleRef.get<unknown>(c.scheduler)).toBeInstanceOf(c.scheduler);
    await moduleRef.close();
  });

  it("the factory still picks the Pg implementation when the shared pool exists", () => {
    expect(field(c.factory(new AuditDbPool(fakePool)), c.seam)).toBeInstanceOf(c.pg);
  });

  it("lists the processor, worker and scheduler in their old registration order", () => {
    expect(tokensOf(c.providers)).toEqual([c.processor, c.worker, c.scheduler]);
  });

  it("one processor instance serves the worker in the full WorkerModule", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    expect(field(moduleRef.get<unknown>(c.worker), "processor")).toBe(moduleRef.get<unknown>(c.processor));
    await moduleRef.close();
  });
});
