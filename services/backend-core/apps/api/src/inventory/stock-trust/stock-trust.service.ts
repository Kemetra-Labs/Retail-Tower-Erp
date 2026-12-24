/**
 * StockTrustService — RTV-61: `readStockTrust` with the other modules' facts injected, so every read that shows a stock
 * figure asks the one rule the same way.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';

import { INVENTORY_COUNT_SALES, type InventoryCountSales } from '../count-sales.port';
import { INVENTORY_OPEN_QUARANTINE, type InventoryOpenQuarantine } from '../count-open-quarantine.port';
import { INVENTORY_ERP_STOCK_GAPS, type InventoryErpStockGaps } from '../inventory-erp-stock-gaps.port';
import { INVENTORY_PURCHASE_DATES, type InventoryPurchaseDates } from '../inventory-purchase-dates.port';
import { INVENTORY_SALES_HISTORY, type InventorySalesHistory } from '../inventory-sales-history.port';
import { readStockTrust, type StockTrust, type TrustPair } from './stock-trust';

@Injectable()
export class StockTrustService {
  constructor(
    @Inject(INVENTORY_SALES_HISTORY) private readonly sales: InventorySalesHistory,
    @Inject(INVENTORY_OPEN_QUARANTINE) private readonly quarantine: InventoryOpenQuarantine,
    @Inject(INVENTORY_ERP_STOCK_GAPS) private readonly erpGaps: InventoryErpStockGaps,
    @Inject(INVENTORY_PURCHASE_DATES) private readonly purchaseDates: InventoryPurchaseDates,
    @Inject(INVENTORY_COUNT_SALES) private readonly countSales: InventoryCountSales,
  ) {}

  /** Each item with its trust, in order. The transaction rules of `readStockTrust` apply. */
  async withTrust<T>(
    client: PoolClient,
    tenantId: string,
    items: readonly T[],
    pairOf: (item: T) => TrustPair,
  ): Promise<{ readonly item: T; readonly trust: StockTrust }[]> {
    const { sales, quarantine, erpGaps, purchaseDates, countSales } = this;
    const ports = { sales, quarantine, erpGaps, purchaseDates, countSales };
    const trusts = await readStockTrust(client, ports, tenantId, items.map(pairOf));
    return items.map((item, i) => {
      const trust = trusts[i];
      if (trust === undefined) throw new Error('stock-trust: no answer for a pair');
      return { item, trust };
    });
  }
}
