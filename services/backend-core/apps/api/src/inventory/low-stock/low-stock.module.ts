/**
 * ConsoleLowStockModule — RT-1069: the console low-stock read
 * (`inventory/low-stock.yaml`, `consoleListLowStock`) over
 * `product_stock_levels` (0078) and the stock ledger.
 *
 * Imports:
 *   - `AuthModule`    — `PG_POOL` + the session/token repositories the
 *                       session-only `SessionOnlyAdminGuard` uses.
 *   - `ContextModule` — `TenantContextGuard` (publishes `request.context`) and
 *                       `MembershipRepository` (the caller's role → store scope).
 * The trust rule needs the four global inverted ports of `StockTrustService`, provided by the composition root.
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { StockTrustService } from "../stock-trust/stock-trust.service";
import { ConsoleLowStockController } from "./low-stock.controller";
import { ConsoleLowStockService } from "./low-stock.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [ConsoleLowStockController],
  providers: [ConsoleLowStockService, StockTrustService],
  exports: [ConsoleLowStockService],
})
export class ConsoleLowStockModule {}
