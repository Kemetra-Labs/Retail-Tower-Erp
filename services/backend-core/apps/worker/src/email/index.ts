/**
 * The worker's `email` port (RT-1525; RT-1453 port convention): the BullMQ worker factory contract
 * other worker modules share. Import it type-only where a runtime edge to `email/` would close a
 * module cycle (RT-1454).
 */
export { WORKER_FACTORY, type EmailJobHandler, type JobLike, type WorkerFactory, type WorkerLike } from "./email.worker";
export { EMAIL_ADAPTER, type EmailAdapter } from "./email.adapter";
export { EMAIL_CONFIG, type EmailConfig } from "./email.config";
export { escapeHtml } from "./templates";
export { EMAIL_JOB_NAMES } from "./job-names";
