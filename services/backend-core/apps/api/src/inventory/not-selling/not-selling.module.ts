/**
 * ConsoleNotSellingModule — RTV-143: the console not-selling stock list (`inventory/not-selling.yaml`,
 * `consoleListNotSellingStock`). Read only.
 *
 * Imports `AuthModule` (`PG_POOL` and the repositories of `SessionOnlyAdminGuard`) and `ContextModule`
 * (`TenantContextGuard`, `MembershipRepository`). Needs the global inverted ports the composition root (`app.module.ts`)
 * provides, as the reorder suggestions do: `INVENTORY_STORE_DIRECTORY`, `INVENTORY_SALES_HISTORY`, and for
 * `StockTrustService` `INVENTORY_OPEN_QUARANTINE`, `INVENTORY_ERP_STOCK_GAPS` and `INVENTORY_PURCHASE_DATES`.
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { StockTrustService } from "../stock-trust/stock-trust.service";
import { ConsoleNotSellingController } from "./not-selling.controller";
import { ConsoleNotSellingService } from "./not-selling.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [ConsoleNotSellingController],
  providers: [ConsoleNotSellingService, StockTrustService],
})
export class ConsoleNotSellingModule {}
