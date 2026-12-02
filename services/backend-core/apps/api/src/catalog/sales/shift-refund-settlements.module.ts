/**
 * RT-1624 — provides the pos-shifts inverted port `SHIFT_REFUND_SETTLEMENTS` (catalog's adapter) to every
 * module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like
 * `ProductSaleLinesPortModule`. `PosShiftsModule` must not import it (pos-shifts may not import catalog,
 * RT-1454 cycle). A test module that mounts `PosShiftsModule` without `AppModule` imports this module
 * too; without it Nest refuses to boot, which is intended (the binding is not optional).
 */
import { Global, Module } from "@nestjs/common";

import { SHIFT_REFUND_SETTLEMENTS } from "../../pos-shifts";
import { shiftRefundSettlementReader } from "./shift-refund-settlements";

@Global()
@Module({
  providers: [{ provide: SHIFT_REFUND_SETTLEMENTS, useValue: shiftRefundSettlementReader }],
  exports: [SHIFT_REFUND_SETTLEMENTS],
})
export class ShiftRefundSettlementsModule {}
