/**
 * ProductReconciliationReadsModule — the `erp-sync` port of the read-only ERP product reconciliation reads the AI
 * evidence builder calls IN PROCESS with the caller's own session tenant and store scope (RT-1689, Manager Catalog
 * Quality). Split from `catalog/catalog-quality-reads.module.ts` unchanged when the ERP sync side left `catalog`
 * (RT-1463). A root `*.module.ts` (a public file of `erp-sync`); the AI caller narrows the service to its
 * GET-equivalent methods (`Pick<...>`), so no write is reachable from it.
 */
import { Module } from "@nestjs/common";

import { ErpnextProductReconciliationModule } from "./erpnext-product-reconciliation/erpnext-product-reconciliation.module";

export { ErpnextProductReconciliationService, RunNotFoundError } from "./erpnext-product-reconciliation/erpnext-product-reconciliation.service";
export type { BacklogItem, ProductReconciliationResultBody, ProductReconciliationRunBody } from "./erpnext-product-reconciliation/product-reconciliation.projection";

@Module({
  imports: [ErpnextProductReconciliationModule],
  exports: [ErpnextProductReconciliationModule],
})
export class ProductReconciliationReadsModule {}
