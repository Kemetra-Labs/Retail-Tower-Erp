/**
 * CatalogQualityReadsModule — RT-1689 (Manager Catalog Quality Ask/Explain, AI-WS05C S09): the
 * `catalog` port of the read-only catalog-quality reads the AI evidence builder calls IN PROCESS with
 * the caller's own session tenant and store scope.
 *
 * A root `*.module.ts` (a public file of `catalog`, RT-1453), as `sync-ops-reads.module.ts`. Only the
 * read services, their wire types and their not-found / refusal errors are exported here; the AI
 * caller narrows each service to its GET-equivalent methods (`Pick<...>`), so no catalog write is
 * reachable from it.
 */
import { Module } from "@nestjs/common";

import { CatalogImportModule } from "./catalog-import/catalog-import.module";
import { ErpnextProductReconciliationModule } from "./erpnext-product-reconciliation/erpnext-product-reconciliation.module";
import { UnknownItemsModule } from "./unknown-items/unknown-items.module";

export { CatalogImportService, ImportBatchNotFoundError } from "./catalog-import/catalog-import.service";
export { ImportBatchRefusedError } from "./catalog-import/import-batch-refusal";
export type { CatalogImportBatchBody } from "./catalog-import/catalog-import.projections";
export type { CatalogImportRowBody } from "./catalog-import/import-row-page";
export { UnknownItemsService, type UnknownItemRow } from "./unknown-items/unknown-items.service";
export { ErpnextProductReconciliationService, RunNotFoundError } from "./erpnext-product-reconciliation/erpnext-product-reconciliation.service";
export type { BacklogItem, ProductReconciliationResultBody, ProductReconciliationRunBody } from "./erpnext-product-reconciliation/product-reconciliation.projection";

@Module({
  imports: [CatalogImportModule, UnknownItemsModule, ErpnextProductReconciliationModule],
  exports: [CatalogImportModule, UnknownItemsModule, ErpnextProductReconciliationModule],
})
export class CatalogQualityReadsModule {}
