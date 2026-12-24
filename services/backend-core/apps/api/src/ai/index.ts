/**
 * The `ai` module's port (RT-1453 module boundaries). Other modules import from here, not from the
 * files inside. RT-1539: the Manager Sales Ask/Explain module, for the composition root.
 */
export { ManagerSalesModule } from "./manager-sales/manager-sales.module";
export { ManagerOpsModule } from "./manager-ops/manager-ops.module";
export { ManagerCatalogModule } from "./manager-catalog/manager-catalog.module";
export { ManagerShiftModule } from "./manager-shift/manager-shift.module";
export { ManagerStockModule } from "./manager-stock/manager-stock.module";
/** RTV-85: the rating of an Ask answer. */
export { AnswerFeedbackModule } from "./answer-feedback/answer-feedback.module";
