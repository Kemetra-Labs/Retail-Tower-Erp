/**
 * EmailWorker — slice 6 (T090) + T301-partial wiring.
 *
 * Thin BullMQ glue. Knows two things and only two things:
 *   1. The queue name (`"email"`, mirroring `apps/api/src/auth/auth.module.ts`).
 *   2. How to delegate `(job.name, job.data)` to the injected
 *      `EmailProcessor` from PR #15.
 *
 * Everything else — provider SDK selection (PQ-1), per-queue metrics —
 * lives in other slices. Retry/backoff/DLQ defaults are read from
 * `@data-pulse-2/shared/queues/queue-config` (single source of truth)
 * and forwarded to the underlying BullMQ worker via `WorkerFactory`.
 *
 * Why a `WorkerFactory` instead of constructing `new Worker(...)` here?
 * --------------------------------------------------------------------
 *   - Tests can inject a `FakeWorkerFactory` and capture the registered
 *     handler + options without booting Redis or BullMQ.
 *   - Production wiring (`worker.module.ts`) injects a
 *     `BullMqWorkerFactory` that builds the real BullMQ `Worker`.
 *   - Same `*Like`-interface pattern PR #14 (`QueueLike`) and PR #15
 *     (`RecordingEmailAdapter`) used. One repo idiom.
 *
 * Lifecycle
 * ---------
 * Inherited from `RepeatableWorker` (`common/repeatable-worker.ts`): started
 * imperatively by `main.ts`, closed by Nest's `onModuleDestroy`; `start()` and
 * `close()` are idempotent (the spec pins both).
 */
import { Inject, Injectable } from "@nestjs/common";
import { type DefaultWorkerOptionsShape } from "@data-pulse-2/shared/queues/queue-config";
import { EmailProcessor } from "./email.processor";
import { RepeatableWorker, writeWorkerErrorLine } from "../common/repeatable-worker";
import { QUEUE_NAMES } from "@data-pulse-2/shared";

/**
 * The queue name shared with `EmailQueueProducer`. Mirrors
 * `EMAIL_QUEUE_NAME` in `apps/api/src/auth/auth.module.ts`.
 *
 * The literal MUST equal the producer's literal; a unit test pins
 * the string so any future drift fails CI loudly. We deliberately do
 * NOT import from `apps/api` — apps must not depend on each other.
 */
export const EMAIL_QUEUE_NAME = QUEUE_NAMES.email;

/**
 * The handler the BullMQ worker invokes for each job. We narrow to
 * just the two fields we use — the test fakes don't need to mock the
 * entire BullMQ `Job` type.
 */
export interface JobLike {
  readonly name: string;
  readonly data: unknown;
  /**
   * The BullMQ job id, when the transport has one (RT-179: a job-scheduler
   * job's id carries its scheduled time). Optional; existing handlers ignore it.
   */
  readonly id?: string | undefined;
}

export type EmailJobHandler = (job: JobLike) => Promise<void>;

/**
 * Minimal surface our underlying worker exposes. Lets tests substitute
 * a `FakeWorker` without pulling in BullMQ's actual `Worker` class
 * (which would require Redis to construct).
 */
export interface WorkerLike {
  on(event: "error", listener: (err: Error) => void): unknown;
  close(): Promise<void>;
}

/**
 * Worker-side options forwarded to the underlying BullMQ Worker.
 * Structurally compatible with `DefaultWorkerOptionsShape` from shared.
 */
export type WorkerStartOptions = DefaultWorkerOptionsShape;

/**
 * Builds the underlying `WorkerLike` for a given (queueName, handler,
 * options). `options` are spread into `new Worker(name, handler,
 * { connection, ...options })`. Production: `BullMqWorkerFactory`
 * (`worker.module.ts`) constructs a real `bullmq.Worker`. Dev / test
 * without Redis: `NoOpWorkerFactory` returns a no-op worker.
 */
export interface WorkerFactory {
  create(
    queueName: string,
    handler: EmailJobHandler,
    options: WorkerStartOptions,
  ): WorkerLike;
}

export const WORKER_FACTORY = "WORKER_FACTORY";

@Injectable()
export class EmailWorker extends RepeatableWorker {
  constructor(
    private readonly processor: EmailProcessor,
    @Inject(WORKER_FACTORY)
    workerFactory: WorkerFactory,
  ) {
    super(EMAIL_QUEUE_NAME, workerFactory);
  }

  protected handleJob(job: JobLike): Promise<void> {
    return this.processor.process(job.name, job.data);
  }

  /** Diagnostic only. The defaults read from shared own retry/DLQ. */
  protected onWorkerError(err: Error): void {
    writeWorkerErrorLine("email.worker", err);
  }
}
