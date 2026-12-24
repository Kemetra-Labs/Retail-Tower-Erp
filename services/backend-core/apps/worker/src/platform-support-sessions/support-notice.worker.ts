/**
 * RTV-58 — BullMQ glue for the support notice sweep (shared `RepeatableWorker`). A worker-level error
 * logs its class only: a BullMQ / Redis message can embed a connection string.
 */
import { Inject, Injectable } from "@nestjs/common";
import { QUEUE_NAMES } from "@data-pulse-2/shared";

import { defaultWorkerLogger, logWorkerErrorClass, RepeatableWorker } from "../common/repeatable-worker";
import { type JobLike, WORKER_FACTORY, type WorkerFactory } from "../email";
import { SupportNoticeProcessor } from "./support-notice.processor";

export const SUPPORT_NOTICE_QUEUE_NAME = QUEUE_NAMES.supportNoticeSweep;

const COMPONENT = "support-notice.worker";

@Injectable()
export class SupportNoticeWorker extends RepeatableWorker {
  constructor(
    private readonly processor: SupportNoticeProcessor,
    @Inject(WORKER_FACTORY) workerFactory: WorkerFactory,
  ) {
    super(SUPPORT_NOTICE_QUEUE_NAME, workerFactory);
  }

  /** No new claim once shutdown starts, so a send is not cut off from its `markSent` by the closing pool. */
  override async close(): Promise<void> {
    this.processor.stop();
    await super.close();
  }

  protected async handleJob(job: JobLike): Promise<void> {
    await this.processor.process(job.name);
  }

  protected onWorkerError(err: Error): void {
    logWorkerErrorClass(defaultWorkerLogger(COMPONENT), COMPONENT, err);
  }
}
