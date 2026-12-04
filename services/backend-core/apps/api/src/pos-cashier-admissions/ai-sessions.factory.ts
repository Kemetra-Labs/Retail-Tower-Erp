/**
 * Builds `CashierAiSessionsService` on the production ports (RT-1700): the NOBYPASSRLS domain pool for every
 * session, admission, eligibility and audit statement; the auth-lookup pool for the identity links only; the shared
 * `RateLimiter` for the per-device mint limit (fail-open after the admissions limiter timeout, ADR 0009 D3).
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Logger } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import type { RateLimiter } from "../common/rate-limit/rate-limit";
import { readCashierAiSessionPolicy } from "./ai-sessions.config";
import { AiSessionsRepository } from "./ai-sessions.repository";
import { CashierAiSessionsService } from "./ai-sessions.service";
import { AdmissionAuditRepository } from "./cashier-admissions.audit";
import { readTakeoverLimiterTimeoutMs } from "./cashier-admissions.config";
import { CashierAdmissionsRepository } from "./cashier-admissions.repository";
import { CashierEligibilityRepository } from "./cashier-eligibility";
import { TakeoverRateLimit } from "./takeover-rate-limit";

const AI_SESSION_MINT_BUCKET_NAME = "cashierAiSessionMint";

/** DI token of the `CashierAiSessionsService` instance, provided and exported by `CashierAdmissionsModule`. */
export const CASHIER_AI_SESSIONS = "CASHIER_AI_SESSIONS";

export interface CashierAiSessionsDeps {
  /** The domain pool (NOBYPASSRLS): every statement runs under the tenant GUC. */
  readonly pool: Pool;
  /** The auth-lookup pool: reads `external_identity_links` only. */
  readonly lookupPool: Pool;
  readonly limiter: RateLimiter;
  readonly logger: Logger;
}

export function createCashierAiSessionsService(deps: CashierAiSessionsDeps): CashierAiSessionsService {
  return new CashierAiSessionsService({
    tx: <T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> =>
      runWithTenantContext(deps.pool, { tenantId, isPlatformAdmin: false }, work),
    sessions: new AiSessionsRepository(),
    admissions: new CashierAdmissionsRepository(),
    eligibility: new CashierEligibilityRepository(deps.lookupPool),
    mintLimit: new TakeoverRateLimit(deps.limiter, deps.logger, {
      timeoutMs: readTakeoverLimiterTimeoutMs(),
      bucketName: AI_SESSION_MINT_BUCKET_NAME,
    }),
    audit: new AdmissionAuditRepository(),
    logger: deps.logger,
    policy: () => readCashierAiSessionPolicy(),
  });
}
