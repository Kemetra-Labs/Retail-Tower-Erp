/**
 * RTV-83 — the morning summary sweep's Nest providers. `WorkerModule` spreads them. They need from the
 * root: `AuditDbPool` (the shared domain pool), the email module's transport and `WORKER_FACTORY`.
 */
import type { Provider } from "@nestjs/common";
import { morningBriefingEmailEnabled } from "@data-pulse-2/shared";

import { AuditDbPool } from "../common/audit-db-pool";
import { EMAIL_ADAPTER, EMAIL_CONFIG, type EmailAdapter, type EmailConfig } from "../email";
import { poolOrNoOp } from "../observability/pool-or-noop";
import { MorningBriefingProcessor } from "./morning-briefing.processor";
import { NoOpMorningBriefingRepository, PgMorningBriefingRepository } from "./morning-briefing.repository";
import { MorningBriefingScheduler } from "./morning-briefing.scheduler";
import { MorningBriefingWorker } from "./morning-briefing.worker";

function morningBriefingProcessorFactory(wrapper: AuditDbPool, adapter: EmailAdapter, config: EmailConfig): MorningBriefingProcessor {
  return new MorningBriefingProcessor({
    repo: poolOrNoOp(
      wrapper.pool,
      () => new NoOpMorningBriefingRepository(),
      (pool) => new PgMorningBriefingRepository(pool),
    ),
    sender: { send: (message) => adapter.send(message) },
    consoleUrl: config.consoleBaseUrl,
    enabled: morningBriefingEmailEnabled(),
  });
}

export const MORNING_BRIEFING_PROVIDERS: readonly Provider[] = [
  {
    provide: MorningBriefingProcessor,
    useFactory: morningBriefingProcessorFactory,
    inject: [AuditDbPool, EMAIL_ADAPTER, EMAIL_CONFIG],
  },
  MorningBriefingWorker,
  MorningBriefingScheduler,
];
