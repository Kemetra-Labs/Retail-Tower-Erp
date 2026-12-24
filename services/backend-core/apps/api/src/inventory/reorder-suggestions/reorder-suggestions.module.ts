/**
 * ConsoleReorderSuggestionsModule — RT-1840: the console reorder suggestions (`inventory/reorder-suggestions.yaml`,
 * `consoleListReorderSuggestions`, and RTV-54's `consoleGetReorderExplanation`). Read only.
 *
 * Imports:
 *   - `AuthModule`    — `PG_POOL` + the session/token repositories the session-only `SessionOnlyAdminGuard` uses.
 *   - `ContextModule` — `TenantContextGuard` (publishes `request.context`) and `MembershipRepository` (the caller's
 *                       role → store scope).
 * Needs five global inverted ports the composition root (`app.module.ts`) provides: `INVENTORY_STORE_DIRECTORY`
 * (`stores/inventory-store-directory.module.ts`), `INVENTORY_SALES_HISTORY` (`sales/inventory-sales-history.module.ts`),
 * `INVENTORY_OPEN_QUARANTINE` (`sales/inventory-open-quarantine.module.ts`), `INVENTORY_ERP_STOCK_GAPS`
 * (`erp-sync/inventory-erp-stock-gaps.module.ts`) and `INVENTORY_PURCHASE_DATES`
 * (`purchasing/inventory-purchase-dates.module.ts`).
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { StockTrustService } from "../stock-trust/stock-trust.service";
import { ReorderExplanationService } from "./reorder-explanation.service";
import { ConsoleReorderSuggestionsController } from "./reorder-suggestions.controller";
import { ConsoleReorderSuggestionsService } from "./reorder-suggestions.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [ConsoleReorderSuggestionsController],
  providers: [ConsoleReorderSuggestionsService, ReorderExplanationService, StockTrustService],
  exports: [ConsoleReorderSuggestionsService, ReorderExplanationService],
})
export class ConsoleReorderSuggestionsModule {}
