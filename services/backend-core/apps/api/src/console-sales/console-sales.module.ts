/**
 * ConsoleSalesModule — RT-562 (RT-556 F2): the console read of received sales
 * (`console-sales.openapi.yaml`) for Admin-Console spec 012, and RT-649: their
 * deterministic summary (`console-sales-summary.openapi.yaml`) for
 * Admin-Console spec 009 P-6, and RT-1053: the sales by store
 * (`console-sales-by-store.openapi.yaml`) for the «Sales by store» report,
 * and RT-1837: the per-cashier exception summary
 * (`console-cashier-exceptions.openapi.yaml`), and RTV-82: the unusual results
 * (`console-unusual-results.openapi.yaml`), and RTV-144: the cash differences per store
 * (`console-cash-differences.openapi.yaml`), and RTV-167: the sales by product
 * (`console-sales-by-product.openapi.yaml`), and RTV-145: the sales change
 * (`console-sales-change.openapi.yaml`). Read only.
 *
 * Imports:
 *   - `AuthModule`    — `PG_POOL` + the session/token repositories the
 *                       session-only `SessionOnlyAdminGuard` uses.
 *   - `ContextModule` — `TenantContextGuard` (publishes `request.context`) and
 *                       `MembershipRepository` (the caller's role → store scope).
 *   - `AuditModule`   — the global `AuditEmitterInterceptor` the `@Auditable`
 *                       decorators trigger.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { ConsoleCashDifferencesController } from "./console-cash-differences.controller";
import { ConsoleCashDifferencesService } from "./console-cash-differences.service";
import { ConsoleCashierExceptionsController } from "./console-cashier-exceptions.controller";
import { ConsoleCashierExceptionsService } from "./console-cashier-exceptions.service";
import { ConsoleSalesChangeController } from "./console-sales-change.controller";
import { ConsoleSalesChangeService } from "./console-sales-change.service";
import { ConsoleSalesByProductController } from "./console-sales-by-product.controller";
import { ConsoleSalesByProductService } from "./console-sales-by-product.service";
import { ConsoleSalesByStoreController } from "./console-sales-by-store.controller";
import { ConsoleSalesByStoreService } from "./console-sales-by-store.service";
import { ConsoleSalesSummaryController } from "./console-sales-summary.controller";
import { ConsoleSalesSummaryService } from "./console-sales-summary.service";
import { ConsoleSalesController } from "./console-sales.controller";
import { ConsoleUnusualResultsController } from "./console-unusual-results.controller";
import { ConsoleUnusualResultsService } from "./console-unusual-results.service";
import { SCAN_LIMIT_DEFAULT } from "./console-sales.query";
import { CONSOLE_SALES_SCAN_LIMIT, ConsoleSalesReadService } from "./console-sales.service";

@Module({
  imports: [AuthModule, AuditModule, ContextModule],
  controllers: [
    ConsoleSalesController,
    ConsoleSalesSummaryController,
    ConsoleSalesByStoreController,
    ConsoleSalesByProductController,
    ConsoleSalesChangeController,
    ConsoleCashierExceptionsController,
    ConsoleUnusualResultsController,
    ConsoleCashDifferencesController,
  ],
  providers: [
    ConsoleSalesReadService,
    ConsoleCashierExceptionsService,
    ConsoleSalesSummaryService,
    ConsoleSalesByStoreService,
    ConsoleSalesByProductService,
    ConsoleSalesChangeService,
    ConsoleUnusualResultsService,
    ConsoleCashDifferencesService,
    { provide: CONSOLE_SALES_SCAN_LIMIT, useValue: SCAN_LIMIT_DEFAULT },
  ],
  // RT-1539: Manager Sales Ask/Explain reads both aggregates in-process (through `index.ts`).
  // RT-1667: the sale detail is also read in process by the Manager Ops evidence builder (its erpPosting view only).
  exports: [ConsoleSalesSummaryService, ConsoleSalesByStoreService, ConsoleSalesReadService],
})
export class ConsoleSalesModule {}
