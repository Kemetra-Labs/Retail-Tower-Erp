/**
 * RTV-58 — registers the support notice sweep, every minute (shared `RepeatableScheduler`).
 *
 * No BullMQ retries: a notice carries its own waiting time, and the next tick is a minute away.
 */
import { Injectable } from "@nestjs/common";

import { RepeatableScheduler } from "../common/repeatable-scheduler";
import { SUPPORT_NOTICE_INTERVAL_MS } from "./support-notice.config";
import { SUPPORT_NOTICE_JOB_NAME } from "./support-notice.processor";
import { SUPPORT_NOTICE_QUEUE_NAME } from "./support-notice.worker";

@Injectable()
export class SupportNoticeScheduler extends RepeatableScheduler {
  constructor() {
    super({
      label: "SupportNoticeScheduler",
      description: "the support notice sweep",
      queueName: SUPPORT_NOTICE_QUEUE_NAME,
      jobName: SUPPORT_NOTICE_JOB_NAME,
      resolveEveryMs: () => SUPPORT_NOTICE_INTERVAL_MS,
      retries: false,
      dropFinished: true,
    });
  }
}
