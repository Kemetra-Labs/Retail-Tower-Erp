/**
 * The job names the worker's producers and schedulers use (the email queue
 * has three). These are BullMQ job names, so they differ from the metrics'
 * coarser `WORKER_JOB_NAMES` labels (`auth.password-reset` vs `email`). A
 * queue added without a name here fails safe: no `job_name` tag.
 *
 * RT-1551: this list names a job of almost every worker module, so it lives in
 * the composition root, next to `worker.module.ts`, which hands it to the
 * Sentry failed-job listener (`observability/sentry/failed-job.ts`). Kept in
 * `observability/` it made that shared module import every module that
 * imports its metrics, the hub of the worker's module import cycles (RT-1454).
 * Each name still comes from its module's port (index.ts).
 */
import { QUEUE_NAMES } from "@data-pulse-2/shared";

import { RESERVATION_SWEEP_JOB_NAME } from "./ai-usage";
import { AUDIT_FANOUT_JOB_NAME, AUDIT_RETENTION_JOB_NAME } from "./audit";
import { REPLAY_PURGE_JOB_NAME } from "./pos-cashier-admissions";
import { EMAIL_JOB_NAMES } from "./email";
import { PROVISIONING_SWEEP_JOB_NAME } from "./erp-provisioning";
import { STOCK_RUN_SWEEP_JOB_NAME } from "./erp-sync";
import { OUTBOX_RETENTION_JOB_NAME, OUTBOX_SALE_PROCESSING_JOB_NAME } from "./outbox";
import { MORNING_BRIEFING_JOB_NAME } from "./morning-briefing";
import { SUPPORT_NOTICE_JOB_NAME } from "./platform-support-sessions";
import { SALE_REDRIVE_JOB_NAME } from "./sales";

export const DECLARED_JOB_NAMES: ReadonlySet<string> = new Set([
  ...Object.values(EMAIL_JOB_NAMES),
  AUDIT_FANOUT_JOB_NAME,
  AUDIT_RETENTION_JOB_NAME,
  OUTBOX_SALE_PROCESSING_JOB_NAME,
  OUTBOX_RETENTION_JOB_NAME,
  STOCK_RUN_SWEEP_JOB_NAME,
  REPLAY_PURGE_JOB_NAME,
  SALE_REDRIVE_JOB_NAME,
  RESERVATION_SWEEP_JOB_NAME,
  PROVISIONING_SWEEP_JOB_NAME,
  // RT-1503: the catalogue import retention job is named after its queue.
  QUEUE_NAMES.catalogImportRetention,
  // RT-1034: the sync-failure alert sweep is named after its queue.
  QUEUE_NAMES.syncFailureAlertSweep,
  SUPPORT_NOTICE_JOB_NAME,
  MORNING_BRIEFING_JOB_NAME,
]);
