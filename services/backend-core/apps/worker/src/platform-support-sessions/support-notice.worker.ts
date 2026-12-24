/**
 * RTV-58 — BullMQ glue for the support notice sweep (shared `StoppableSweepWorker`).
 */
import { Inject, Injectable } from "@nestjs/common";
import { QUEUE_NAMES } from "@data-pulse-2/shared";

import { StoppableSweepWorker } from "../common/stoppable-sweep-worker";
import { WORKER_FACTORY, type WorkerFactory } from "../email";
import { SupportNoticeProcessor } from "./support-notice.processor";

export const SUPPORT_NOTICE_QUEUE_NAME = QUEUE_NAMES.supportNoticeSweep;

const COMPONENT = "support-notice.worker";

@Injectable()
export class SupportNoticeWorker extends StoppableSweepWorker {
  constructor(processor: SupportNoticeProcessor, @Inject(WORKER_FACTORY) workerFactory: WorkerFactory) {
    super(processor, COMPONENT, SUPPORT_NOTICE_QUEUE_NAME, workerFactory);
  }
}
