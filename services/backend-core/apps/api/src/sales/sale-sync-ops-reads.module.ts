/**
 * SyncOpsReadsModule — RT-1667 (Manager Ops Ask/Explain, the sync doctor): the `sales` port of the
 * read-only sync-ops reads the AI evidence builder calls IN PROCESS with the caller's own session
 * context, so each read's store-scope check runs again.
 *
 * A root `*.module.ts` (a public file of `sales`, RT-1453) rather than `sales/index.ts`: exporting
 * these Nest modules from the index would close import cycles through `inventory` (RT-1454). Only the
 * GET-equivalent read services and their wire types are exported here; the AI caller never uses the
 * repair or write-off services (`SaleQuarantineRepairService`, the write-off method) and this port
 * does not name them. RT-1463: the ERPNext sync-ops reads moved to `erp-sync`
 * (`erp-sync/erpnext-sync-ops-reads.module.ts`), and this file moved from `catalog/sync-ops-reads.module.ts`
 * with the sales module (PR 3a).
 */
import { Module } from "@nestjs/common";

import { SaleSyncOpsModule } from "./sale-sync-ops/sale-sync-ops.module";

export {
  SaleSyncNotFoundError,
  SaleSyncOpsReadModelService,
  type SaleAuditTimelineBody,
  type SaleSyncStatusBody,
} from "./sale-sync-ops/sale-sync-ops.read-model.service";
export { SaleQuarantineOpsService, type QuarantinedSaleBody } from "./sale-sync-ops/sale-quarantine-ops.service";

@Module({
  imports: [SaleSyncOpsModule],
  exports: [SaleSyncOpsModule],
})
export class SyncOpsReadsModule {}
