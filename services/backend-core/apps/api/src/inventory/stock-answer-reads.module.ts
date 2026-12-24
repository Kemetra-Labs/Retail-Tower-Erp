/**
 * StockAnswerReadsModule — RTV-64 (Ask about stock): the `inventory` port of the three stock reads the AI evidence builder
 * calls IN PROCESS with the caller's own session tenant and store scope.
 *
 * A root `*.module.ts` (a public file of `inventory`, RT-1453), as `catalog/catalog-quality-reads.module.ts`. The services
 * only read; the AI caller still narrows each to the one method it uses.
 */
import { Module } from "@nestjs/common";

import { ConsoleLowStockModule } from "./low-stock/low-stock.module";
import { ConsoleReorderSuggestionsModule } from "./reorder-suggestions/reorder-suggestions.module";

export { ConsoleLowStockService, LowStockNotFoundError, type LowStockItem } from "./low-stock/low-stock.service";
export { ReorderExplanationService, type ReorderExplanation } from "./reorder-suggestions/reorder-explanation.service";
export { REORDER_LIMIT_MAX, REORDER_TARGET_DEFAULT } from "./reorder-suggestions/reorder-suggestions.query";
export {
  ConsoleReorderSuggestionsService,
  ReorderNotFoundError,
  type ConsoleReorderSuggestionList,
  type ReorderSuggestion,
} from "./reorder-suggestions/reorder-suggestions.service";
export type { StockTrust } from "./stock-trust/stock-trust";

@Module({
  imports: [ConsoleReorderSuggestionsModule, ConsoleLowStockModule],
  exports: [ConsoleReorderSuggestionsModule, ConsoleLowStockModule],
})
export class StockAnswerReadsModule {}
