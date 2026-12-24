/**
 * RTV-83 — BullMQ glue for the morning summary sweep (shared `StoppableSweepWorker`).
 */
import { Inject, Injectable } from "@nestjs/common";
import { QUEUE_NAMES } from "@data-pulse-2/shared";

import { StoppableSweepWorker } from "../common/stoppable-sweep-worker";
import type { WORKER_FACTORY, WorkerFactory } from "../email";
import { MorningBriefingProcessor } from "./morning-briefing.processor";

export const MORNING_BRIEFING_QUEUE_NAME = QUEUE_NAMES.morningBriefingSweep;

const COMPONENT = "morning-briefing.worker";

// A type-only import of the token's value: no runtime edge to `email/` (import-cycle ratchet).
const WORKER_FACTORY_TOKEN: typeof WORKER_FACTORY = "WORKER_FACTORY";

@Injectable()
export class MorningBriefingWorker extends StoppableSweepWorker {
  constructor(processor: MorningBriefingProcessor, @Inject(WORKER_FACTORY_TOKEN) workerFactory: WorkerFactory) {
    super(processor, COMPONENT, MORNING_BRIEFING_QUEUE_NAME, workerFactory);
  }
}
