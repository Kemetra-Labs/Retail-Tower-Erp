/**
 * StoreReceiptDetailsModule — RTV-166 (`store-receipt-details.openapi.yaml`): the till read and the Console read
 * and save of the details printed on a store's receipts. Wired as `CashVariancePolicyModule` is.
 */
import { Module } from "@nestjs/common";
import type { Pool } from "pg";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PosDeviceAuthGuard } from "../auth";
import { ContextModule } from "../context/context.module";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../database";
import { DeviceRepository } from "../pos-operators";
import { StoreReceiptDetailsConsoleController } from "./receipt-details-console.controller";
import { StoreReceiptDetailsDeviceController } from "./receipt-details-device.controller";
import { StoreReceiptDetailsService } from "./receipt-details.service";

@Module({
  imports: [AuthModule, AuditModule, ContextModule],
  controllers: [StoreReceiptDetailsConsoleController, StoreReceiptDetailsDeviceController],
  providers: [
    StoreReceiptDetailsService,
    {
      provide: DeviceRepository,
      useFactory: (lookupPool: Pool, domainPool: Pool): DeviceRepository => new DeviceRepository(lookupPool, domainPool),
      inject: [AUTH_LOOKUP_POOL, PG_POOL],
    },
    PosDeviceAuthGuard,
  ],
})
export class StoreReceiptDetailsModule {}
