/**
 * SyncOpsReadsModule — RT-1667 (Manager Ops Ask/Explain, the sync doctor): the `catalog` port of the
 * read-only sync-ops reads the AI evidence builder calls IN PROCESS with the caller's own session
 * context, so each read's store-scope check runs again.
 *
 * A root `*.module.ts` (a public file of `catalog`, RT-1453) rather than `catalog/index.ts`: exporting
 * these Nest modules from the index would close import cycles through `inventory` (RT-1454). Only the
 * GET-equivalent read services and their wire types are exported here; the AI caller never uses the
 * repair or write-off services (`SaleQuarantineRepairService`, the write-off method) and this port
 * does not name them.
 */
import { Module } from "@nestjs/common";

import { ErpnextSyncOpsModule } from "./erpnext-sync-ops/erpnext-sync-ops.module";
import { SaleSyncOpsModule } from "./sale-sync-ops/sale-sync-ops.module";

export {
  ErpnextSyncOpsReadModelService,
  type DomainSummary,
  type PostingBacklogItem,
  type SyncOpsSummaryBody,
} from "./erpnext-sync-ops/erpnext-sync-ops.read-model.service";
export {
  SaleSyncNotFoundError,
  SaleSyncOpsReadModelService,
  type SaleAuditTimelineBody,
  type SaleSyncStatusBody,
} from "./sale-sync-ops/sale-sync-ops.read-model.service";
export { SaleQuarantineOpsService, type QuarantinedSaleBody } from "./sale-sync-ops/sale-quarantine-ops.service";

@Module({
  imports: [ErpnextSyncOpsModule, SaleSyncOpsModule],
  exports: [ErpnextSyncOpsModule, SaleSyncOpsModule],
})
export class SyncOpsReadsModule {}
