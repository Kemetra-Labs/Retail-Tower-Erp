/**
 * SaleWorker — 008 WIRING slice.
 *
 * Thin BullMQ glue on the shared `RepeatableWorker` base, like `AuditWorker` /
 * `EmailWorker`.
 * Knows two things and only two things:
 *   1. The queue name (`"sale-processing"`).
 *   2. How to delegate each job's envelope to the injected
 *      `SaleProcessingProcessor` from `sale-processing.processor.ts`.
 *
 * Why this slice exists (the functional gap it closes)
 * ----------------------------------------------------
 * `SaleProcessingProcessor` (the Layer-A off-request processor) was merged
 * without a BullMQ `Worker` bootstrap or `worker.module.ts` registration — the
 * processor's own docstring flags this as a KNOWN GAP deferred to "a future
 * worker wiring slice". This is that slice. Without it the worker process
 * cannot consume sale-processing jobs at all.
 *
 * Queue name and producer
 * -----------------------
 * `SALE_PROCESSING_QUEUE_NAME` is `QUEUE_NAMES.saleProcessing` (shared). The
 * producer is `SaleCapturedConsumer`: `SalesService.captureSale` emits the
 * `sale.captured` outbox row in-transaction, the outbox drainer delivers it,
 * and the consumer enqueues onto this queue.
 *
 * Handler shape — differs from AuditWorker
 * -----------------------------------------
 * `AuditFanoutProcessor.process(jobName, data)` takes `(name, data)`.
 * `SaleProcessingProcessor.process(job)` takes the ENVELOPE
 * (`SaleProcessingJob` = `{ saleId, tenantId, storeId, correlationId? }`) and
 * returns a `SaleProcessingResult`. The handler therefore forwards
 * `job.data` (cast to the envelope) and discards the result to satisfy the
 * shared `JobLike → Promise<void>` handler contract. The processor's own
 * `assertJob` is the validation boundary (the audit analogue is its Zod
 * schema) — the worker does NOT re-validate.
 *
 * Tenant context (§II / §V)
 * -------------------------
 * The worker establishes NO tenant context itself — the processor owns that
 * via `runWithTenantContext` before any tenant-scoped DB access. This wrapper
 * must not bypass or pre-empt it; it only delegates.
 *
 * Why a `WorkerFactory` instead of `new Worker(...)` here?
 * --------------------------------------------------------
 * Same idiom as Email/Audit: tests inject a `FakeWorkerFactory` to capture the
 * registered handler + options with no Redis/BullMQ; production injects the
 * shared `BullMqWorkerFactory`.
 *
 * Lifecycle
 * ---------
 * Inherited from `RepeatableWorker` (`common/repeatable-worker.ts`): started
 * imperatively by `main.ts`, closed by Nest's `onModuleDestroy`; `start()` and
 * `close()` are idempotent (the spec pins both).
 */
import { Injectable } from "@nestjs/common";
import { UnrecoverableError } from "bullmq";

import {
  SaleProcessingProcessor,
  type SaleProcessingJob,
} from "./sale-processing.processor";
import { SaleProcessingQuarantinedError } from "./sale-processing-failure";
import { RepeatableWorker, writeWorkerErrorLine } from "../common/repeatable-worker";
import { type JobLike, type WorkerFactory } from "../email";
import { QUEUE_NAMES } from "@data-pulse-2/shared";

/**
 * The BullMQ queue name this worker consumes. DEFINED here (no producer to
 * mirror yet — see file docstring). The future enqueue side MUST use the same
 * literal. The queue name is the transport channel; a job-name string is NOT
 * pinned here — the envelope shape (`SaleProcessingJob`) is the contract.
 */
export const SALE_PROCESSING_QUEUE_NAME = QUEUE_NAMES.saleProcessing;

/**
 * Re-export the shared job-handler / job-like shapes from `email.worker` so the
 * sale worker does not define a parallel set — same `{ name, data }` `JobLike`
 * both other workers consume.
 */
export type { JobLike, WorkerFactory, WorkerLike } from "../email";

@Injectable()
export class SaleWorker extends RepeatableWorker {
  constructor(
    private readonly processor: SaleProcessingProcessor,
    workerFactory: WorkerFactory,
  ) {
    super(SALE_PROCESSING_QUEUE_NAME, workerFactory);
  }

  /**
   * Forwards `job.data` (the `SaleProcessingJob` envelope) to the processor
   * and discards the returned `SaleProcessingResult` — the shared handler
   * contract is `Promise<void>`. The processor's `assertJob` owns envelope
   * validation and throws on a malformed id, which propagates so BullMQ can
   * apply its retry / DLQ policy.
   */
  protected async handleJob(job: JobLike): Promise<void> {
    try {
      await this.processor.process(job.data as SaleProcessingJob);
    } catch (err: unknown) {
      // RT-1233: a quarantined (needs-repair) sale is not retried; the
      // operator repairs it from the Console. Every other error propagates
      // unchanged so BullMQ's retry / backoff applies.
      if (err instanceof SaleProcessingQuarantinedError) {
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }
  }

  /**
   * Diagnostic only. The shared defaults own retry/DLQ. The line carries only
   * the error name/message — NO sale row, line amounts, or payload
   * (FR-042 / FR-092).
   */
  protected onWorkerError(err: Error): void {
    writeWorkerErrorLine("sale.worker", err);
  }
}
