/**
 * ErpnextSupplierBalanceModule — RTV-42: the feed of wanted supplier balance readings and their reports
 * (`erpnext-connector/supplier-balance-feed.yaml`; tables of 0165). Mirrors `ErpnextStockImportModule`.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../../audit/audit.module";
import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { ErpnextSupplierBalanceController } from "./erpnext-supplier-balance.controller";
import { ErpnextSupplierBalanceService } from "./erpnext-supplier-balance.service";

@Module({
  imports: [AuthModule, AuditModule, ContextModule],
  controllers: [ErpnextSupplierBalanceController],
  providers: [ErpnextSupplierBalanceService],
})
export class ErpnextSupplierBalanceModule {}
