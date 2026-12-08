/**
 * CashierAdmissionsModule — RT-113 BC2 (`[GATED]` approval: RT-113 comment
 * 10832).
 *
 * Wires:
 *
 *   CashierAdmissionsController   (@DeviceBearer + PosDeviceAuthGuard)
 *     └─ CashierAdmissionsService
 *          ├─ tx            runWithTenantContext on PG_POOL (the NOBYPASSRLS
 *          │                domain pool): every admission, eligibility,
 *          │                roster and audit statement runs under RLS
 *          ├─ admissions    CashierAdmissionsRepository (0035 tables)
 *          ├─ eligibility   CashierEligibilityRepository
 *          ├─ takeoverLimit TakeoverRateLimit over the shared RateLimiter,
 *          │                bounded by CASHIER_TAKEOVER_LIMITER_TIMEOUT_MS
 *          ├─ audit         AdmissionAuditRepository (in-transaction)
 *          └─ policy        readCashierAdmissionPolicy (env, per request)
 *
 *   PosDeviceAuthGuard ← DeviceRepository on AUTH_LOOKUP_POOL (the pre-tenant
 *   device lookup, as in ReadDownModule).
 *
 * AuthModule supplies PG_POOL, AUTH_LOOKUP_POOL and RateLimiter. The existing
 * `/api/pos/v1/operators/*` routes and their module are untouched.
 *
 * RT-1700: it also provides `CASHIER_AI_SESSIONS` (the cashier AI operator sessions, whose rows and admission reads
 * this module owns) and exports it, with the device guard and its repository, to `CashierAiSessionsModule` (the AI
 * layer's mint/end routes and `AiOperatorAuthGuard`).
 */
import { Module } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Logger } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { AuthModule } from "../auth/auth.module";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../database";
import { PosDeviceAuthGuard } from "../auth/pos-device-auth.guard";
import { RateLimiter } from "../common/rate-limit/rate-limit";
import { createApiLogger } from "../common/api-logger";
import { DeviceRepository } from "../pos-operators/device.repository";
import { CASHIER_AI_SESSIONS, createCashierAiSessionsService } from "./ai-sessions.factory";
import type { CashierAiSessionsService } from "./ai-sessions.service";
import { AdmissionAuditRepository } from "./cashier-admissions.audit";
import { readCashierAdmissionPolicy, readTakeoverLimiterTimeoutMs } from "./cashier-admissions.config";
import { CashierAdmissionsController } from "./cashier-admissions.controller";
import { CashierAdmissionsRepository } from "./cashier-admissions.repository";
import { CashierAdmissionsService, type TenantTransaction } from "./cashier-admissions.service";
import { CashierEligibilityRepository } from "./cashier-eligibility";
import { TakeoverRateLimit } from "./takeover-rate-limit";

export const CASHIER_ADMISSIONS_LOGGER = "CASHIER_ADMISSIONS_LOGGER";

function tenantTransaction(pool: Pool): TenantTransaction {
  return <T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> =>
    runWithTenantContext(pool, { tenantId, isPlatformAdmin: false }, work);
}

@Module({
  imports: [AuthModule],
  controllers: [CashierAdmissionsController],
  providers: [
    {
      provide: CASHIER_ADMISSIONS_LOGGER,
      useFactory: (): Logger =>
        createApiLogger("pos-cashier-admissions"),
    },
    {
      provide: DeviceRepository,
      useFactory: (lookupPool: Pool, domainPool: Pool): DeviceRepository =>
        new DeviceRepository(lookupPool, domainPool),
      inject: [AUTH_LOOKUP_POOL, PG_POOL],
    },
    PosDeviceAuthGuard,
    {
      provide: CashierAdmissionsService,
      useFactory: (
        pool: Pool,
        limiter: RateLimiter,
        logger: Logger,
        lookupPool: Pool,
      ): CashierAdmissionsService =>
        new CashierAdmissionsService({
          tx: tenantTransaction(pool),
          admissions: new CashierAdmissionsRepository(),
          eligibility: new CashierEligibilityRepository(lookupPool),
          takeoverLimit: new TakeoverRateLimit(limiter, logger, { timeoutMs: readTakeoverLimiterTimeoutMs() }),
          audit: new AdmissionAuditRepository(),
          logger,
          policy: () => readCashierAdmissionPolicy(),
        }),
      inject: [PG_POOL, RateLimiter, CASHIER_ADMISSIONS_LOGGER, AUTH_LOOKUP_POOL],
    },
    {
      provide: CASHIER_AI_SESSIONS,
      useFactory: (pool: Pool, lookupPool: Pool, limiter: RateLimiter): CashierAiSessionsService =>
        createCashierAiSessionsService({ pool, lookupPool, limiter, logger: createApiLogger("pos-cashier-ai-sessions") }),
      inject: [PG_POOL, AUTH_LOOKUP_POOL, RateLimiter],
    },
  ],
  exports: [CASHIER_AI_SESSIONS, DeviceRepository, PosDeviceAuthGuard],
})
export class CashierAdmissionsModule {}
