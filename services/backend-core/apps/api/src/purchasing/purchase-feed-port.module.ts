/**
 * RT-1691 — provides the catalog's inverted port `PURCHASE_FEED_PORT` (the purchase documents' frozen posting bodies)
 * to the ERP posting feed. `@Global()` and imported ONCE, by the composition root (`app.module.ts`), as
 * `TransferErpPortModule`: the catalog may not import purchasing (purchasing imports the catalog).
 */
import { Global, Module } from '@nestjs/common';

import { PURCHASE_FEED_PORT } from '../erp-sync';
import { purchaseFeedAdapter } from './purchase-posting.resend';

@Global()
@Module({
  providers: [{ provide: PURCHASE_FEED_PORT, useValue: purchaseFeedAdapter }],
  exports: [PURCHASE_FEED_PORT],
})
export class PurchaseFeedPortModule {}
