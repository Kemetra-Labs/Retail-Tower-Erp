/**
 * RT-1463 — provides the sales inverted port `SALE_ERP_PORT` (the ERP posting adapter) to every module.
 *
 * `@Global()` so sales and console-sales can inject it without importing the ERP side; only `app.module.ts` (and a
 * spec that builds its own module graph) imports this module, as `TransferErpPortModule`.
 */
import { Global, Module } from "@nestjs/common";

import { SALE_ERP_PORT } from "../../catalog";
import { saleErpAdapter } from "./sale-erp.adapter";

@Global()
@Module({
  providers: [{ provide: SALE_ERP_PORT, useValue: saleErpAdapter }],
  exports: [SALE_ERP_PORT],
})
export class SaleErpPortModule {}
