/**
 * RTV-111: provides the pos-shifts inverted port `SHIFT_DRAWER_POSTINGS` (the drawer cash posting rows) to every module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), as `ShiftRefundSettlementsModule`:
 * `PosShiftsModule` must not import it (erp-sync reaches pos-shifts through sales). A test module that mounts
 * `PosShiftsModule` without `AppModule` imports this module too; without it Nest refuses to boot, which is intended.
 * It also holds the tenant's switch (`DrawerCashActivationService`), which no route calls yet.
 */
import { Global, Module } from "@nestjs/common";

import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { SHIFT_DRAWER_POSTINGS } from "../pos-shifts";
import { DrawerCashActivationService } from "./drawer-cash/drawer-cash-activation.service";
import { DRAWER_CASH_POSTING, DRAWER_CASH_POSTING_DEFAULT } from "./drawer-cash/drawer-cash.settings";
import { ErpShiftDrawerPostings } from "./drawer-cash/shift-drawer-postings";

@Global()
@Module({
  imports: [AuthModule, ContextModule],
  providers: [
    { provide: DRAWER_CASH_POSTING, useValue: DRAWER_CASH_POSTING_DEFAULT },
    {
      provide: SHIFT_DRAWER_POSTINGS,
      useFactory: (allowed: boolean): ErpShiftDrawerPostings => new ErpShiftDrawerPostings(allowed),
      inject: [DRAWER_CASH_POSTING],
    },
    DrawerCashActivationService,
  ],
  exports: [SHIFT_DRAWER_POSTINGS],
})
export class ShiftDrawerPostingsModule {}
