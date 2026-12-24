/**
 * RTV-58 — the support notice sweep's Nest providers. `WorkerModule` spreads them. They need from the
 * root: `AuditDbPool` (the shared domain pool), the email module's transport and `WORKER_FACTORY`.
 */
import type { Provider } from "@nestjs/common";

import { supportNoticesEnabled } from "@data-pulse-2/shared";

import { AuditDbPool } from "../common/audit-db-pool";
import { EMAIL_ADAPTER, EMAIL_CONFIG, type EmailAdapter, type EmailConfig } from "../email";
import { recordSupportAccessNotice } from "../observability/metrics/worker.metrics";
import { poolOrNoOp } from "../observability/pool-or-noop";
import { RedisSupportNoticeHeartbeat } from "./support-notice.heartbeat";
import { SupportNoticeProcessor } from "./support-notice.processor";
import { NoOpSupportNoticeRepository, PgSupportNoticeRepository } from "./support-notice.repository";
import { SupportNoticeScheduler } from "./support-notice.scheduler";
import { SupportNoticeWorker } from "./support-notice.worker";

function supportNoticeProcessorProviderFactory(
  wrapper: AuditDbPool,
  adapter: EmailAdapter,
  config: EmailConfig,
  heartbeat: RedisSupportNoticeHeartbeat,
): SupportNoticeProcessor {
  return new SupportNoticeProcessor({
    repo: poolOrNoOp(
      wrapper.pool,
      () => new NoOpSupportNoticeRepository(),
      (pool) => new PgSupportNoticeRepository(pool),
    ),
    mail: { real: config.kind === "ses", send: (message) => adapter.send(message) },
    heartbeat,
    enabled: supportNoticesEnabled(),
    record: recordSupportAccessNotice,
  });
}

export const SUPPORT_NOTICE_PROVIDERS: readonly Provider[] = [
  RedisSupportNoticeHeartbeat,
  {
    provide: SupportNoticeProcessor,
    useFactory: supportNoticeProcessorProviderFactory,
    inject: [AuditDbPool, EMAIL_ADAPTER, EMAIL_CONFIG, RedisSupportNoticeHeartbeat],
  },
  SupportNoticeWorker,
  SupportNoticeScheduler,
];
