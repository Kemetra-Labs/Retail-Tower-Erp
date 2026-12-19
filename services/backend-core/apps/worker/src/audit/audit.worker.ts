/**
 * AuditWorker — PR-D wiring slice.
 *
 * Thin BullMQ glue on the shared `RepeatableWorker` base, like `EmailWorker`. Knows two
 * things and only two things:
 *   1. The queue name (`"audit"`, mirroring `AUDIT_QUEUE_NAME` in
 *      `apps/api/src/audit/audit-queue.producer.ts`).
 *   2. How to delegate `(job.name, job.data)` to the injected
 *      `AuditFanoutProcessor` from `audit-fanout.processor.ts`.
 *
 * Queue-name vs job-name
 * ----------------------
 * The BullMQ *queue name* is the transport channel — `"audit"`. A queue
 * may carry multiple *job-name* message types over time. The current
 * (and only) job name is `"audit-fanout"`, validated downstream by
 * `AuditFanoutProcessor.process` (it throws `UnknownAuditJobError` for
 * any other name). This worker forwards `job.name` verbatim and
 * deliberately does NOT pin the job-name string here — that pin lives
 * in `audit-fanout.processor.ts` and its spec.
 *
 * Why a `WorkerFactory` instead of constructing `new Worker(...)` here?
 * --------------------------------------------------------------------
 *   - Tests can inject a `FakeWorkerFactory` and capture the registered
 *     handler + options without booting Redis or BullMQ.
 *   - Production wiring (`worker.module.ts`) injects the same
 *     `BullMqWorkerFactory` used by `EmailWorker`. The factory is
 *     queue-name-agnostic — `create(queueName, handler, options)`.
 *   - One repo idiom: same `*Like`-interface pattern PR #14
 *     (`QueueLike`), PR #15 (`RecordingEmailAdapter`), and `EmailWorker`
 *     already use.
 *
 * Lifecycle
 * ---------
 * Inherited from `RepeatableWorker` (`common/repeatable-worker.ts`): started
 * imperatively by `main.ts`, closed by Nest's `onModuleDestroy`; `start()` and
 * `close()` are idempotent (the spec pins both).
 */
import { Inject, Injectable } from "@nestjs/common";

import { AuditFanoutProcessor } from "./audit-fanout.processor";
import { RepeatableWorker, writeWorkerErrorLine } from "../common/repeatable-worker";
import {
  type EmailJobHandler as JobHandler,
  type JobLike,
  type WorkerFactory,
  WORKER_FACTORY,
} from "../email";
import { QUEUE_NAMES } from "@data-pulse-2/shared";

/**
 * The queue name shared with the API-side `AuditQueueProducer`. Mirrors
 * `AUDIT_QUEUE_NAME` in `apps/api/src/audit/audit-queue.producer.ts`.
 *
 * The literal MUST equal the producer's literal; the spec pins the
 * string so any future drift fails CI loudly. We deliberately do NOT
 * import from `apps/api` — apps must not depend on each other.
 *
 * NOTE: The queue name (`"audit"`) is intentionally distinct from the
 * job name (`"audit-fanout"`, owned by `AuditFanoutProcessor`). One
 * queue can carry many job names; only `"audit-fanout"` is currently
 * defined.
 */
export const AUDIT_QUEUE_NAME = QUEUE_NAMES.audit;

/**
 * Re-export the shared job-handler / job-like shapes from `email.worker`
 * so the audit worker doesn't define a parallel set. Both workers
 * consume the same minimal `JobLike` shape — `{ name, data }`.
 */
export type { JobLike, WorkerFactory, WorkerLike } from "../email";
export type AuditJobHandler = JobHandler;

@Injectable()
export class AuditWorker extends RepeatableWorker {
  constructor(
    private readonly processor: AuditFanoutProcessor,
    @Inject(WORKER_FACTORY)
    workerFactory: WorkerFactory,
  ) {
    super(AUDIT_QUEUE_NAME, workerFactory);
  }

  /**
   * Forwards `(job.name, job.data)` verbatim — it does NOT validate the job
   * name. `AuditFanoutProcessor.process` owns that validation and throws
   * `UnknownAuditJobError` on mismatch.
   */
  protected handleJob(job: JobLike): Promise<void> {
    return this.processor.process(job.name, job.data);
  }

  /** Diagnostic only. The defaults read from shared own retry/DLQ. */
  protected onWorkerError(err: Error): void {
    writeWorkerErrorLine("audit.worker", err);
  }
}
