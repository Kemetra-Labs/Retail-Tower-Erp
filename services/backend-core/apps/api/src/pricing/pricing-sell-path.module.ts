/**
 * Pricing bundle B — provides the sell-path pricing ports Catalog and Offers declare
 * (`SELL_PATH_PRICING_PORT`, `OFFER_PACK_PRICING_CURRENCY_PORT`; Pricing's one adapter answers
 * both) to every module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like
 * `PricingStoreLifecycleModule`. Catalog and Offers must not import it: Pricing already imports
 * Catalog and Catalog already imports Offers, so either importing Pricing closes a module cycle
 * (RT-1454). A test module that mounts a sell-path surface without `AppModule` imports this
 * module too; without it Nest refuses to boot, which is intended (the binding is not optional).
 */
import { Global, Module } from "@nestjs/common";

import { SELL_PATH_PRICING_PORT } from "../catalog";
import { OFFER_PACK_PRICING_CURRENCY_PORT } from "../offers";
import { PricingSellPathAdapter } from "./pricing-sell-path.adapter";

@Global()
@Module({
  providers: [
    PricingSellPathAdapter,
    { provide: SELL_PATH_PRICING_PORT, useExisting: PricingSellPathAdapter },
    { provide: OFFER_PACK_PRICING_CURRENCY_PORT, useExisting: PricingSellPathAdapter },
  ],
  exports: [SELL_PATH_PRICING_PORT, OFFER_PACK_PRICING_CURRENCY_PORT],
})
export class PricingSellPathModule {}
