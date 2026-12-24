/**
 * RTV-83 — registers the morning summary sweep, every 15 minutes (shared `RepeatableScheduler`).
 * No BullMQ retries: a failed delivery is tried again by a later tick of the same morning.
 */
import { Injectable } from "@nestjs/common";

import { RepeatableScheduler } from "../common/repeatable-scheduler";
import { MORNING_BRIEFING_JOB_NAME } from "./morning-briefing.processor";
import { MORNING_BRIEFING_QUEUE_NAME } from "./morning-briefing.worker";

const MORNING_BRIEFING_INTERVAL_MS = 15 * 60 * 1000;

@Injectable()
export class MorningBriefingScheduler extends RepeatableScheduler {
  constructor() {
    super({
      label: "MorningBriefingScheduler",
      description: "the morning summary sweep",
      queueName: MORNING_BRIEFING_QUEUE_NAME,
      jobName: MORNING_BRIEFING_JOB_NAME,
      resolveEveryMs: () => MORNING_BRIEFING_INTERVAL_MS,
      retries: false,
      dropFinished: true,
    });
  }
}
