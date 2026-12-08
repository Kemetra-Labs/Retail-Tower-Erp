/**
 * CashierAiSessionsModule — RT-1700 (RT-1645 slice d).
 *
 *   CashierAiSessionsController   (@DeviceBearer + PosDeviceAuthGuard)
 *     ├─ CASHIER_AI_SESSIONS      CashierAiSessionsService, from CashierAdmissionsModule (which owns the session rows
 *     │                           and every admission read, on the NOBYPASSRLS domain pool)
 *     └─ CashierAiMintGate        the kill switch and the tenant entitlement (AiEntitlementsModule)
 *   AiOperatorAuthGuard           exported for the future POS cashier AI routes (W8 S01–S05)
 */
import { Module } from "@nestjs/common";

import { AiEntitlementsModule } from "../../ai-entitlements/ai-entitlements.module";
import { CashierAdmissionsModule } from "../../pos-cashier-admissions/cashier-admissions.module";
import { AiOperatorAuthGuard } from "./ai-operator-auth.guard";
import { CashierAiSessionsController } from "./cashier-ai-sessions.controller";
import { CashierAiMintGate } from "./cashier-ai-sessions.gate";

@Module({
  imports: [CashierAdmissionsModule, AiEntitlementsModule],
  controllers: [CashierAiSessionsController],
  providers: [CashierAiMintGate, AiOperatorAuthGuard],
  exports: [AiOperatorAuthGuard, CashierAdmissionsModule],
})
export class CashierAiSessionsModule {}
