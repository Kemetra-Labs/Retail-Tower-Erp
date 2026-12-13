/**
 * ErpnextSyncOpsReadsModule — the `erp-sync` port of the read-only ERPNext sync-ops reads the AI evidence builder
 * calls IN PROCESS with the caller's own session context, so each read's store-scope check runs again (RT-1667,
 * Manager Ops, the sync doctor). Split from `sales/sale-sync-ops-reads.module.ts` unchanged when the ERP sync side left
 * `catalog` (RT-1463). A root `*.module.ts` (a public file of `erp-sync`) rather than `erp-sync/index.ts`, as before:
 * only the GET-equivalent read service and its wire types are exported.
 */
import { Module } from "@nestjs/common";

import { ErpnextSyncOpsModule } from "./erpnext-sync-ops/erpnext-sync-ops.module";

export {
  ErpnextSyncOpsReadModelService,
  type PostingBacklogItem,
  type SyncOpsSummaryBody,
} from "./erpnext-sync-ops/erpnext-sync-ops.read-model.service";

@Module({
  imports: [ErpnextSyncOpsModule],
  exports: [ErpnextSyncOpsModule],
})
export class ErpnextSyncOpsReadsModule {}
