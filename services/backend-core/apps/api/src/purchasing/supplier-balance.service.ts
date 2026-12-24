/**
 * SupplierBalanceService — RTV-42: what is owed to a supplier and how old ERPNext's figures are
 * (console-purchasing.openapi.yaml 1.1.0-draft: `consoleGetSupplierBalance`, `consoleGetSupplierBalanceReading`,
 * `consoleRequestSupplierBalanceReading`). Nothing here calls ERPNext: it reads the kept reading, or asks for a new one,
 * which the Connector picks up.
 */
import { Injectable } from '@nestjs/common';

import { requestSupplierBalanceReading, supplierBalanceReadingState, type SupplierBalanceReadingState } from '../erp-sync';
import { tenantCurrencyCode } from '../tenants';
import { PurchasingBase, notFound, type Body, type PurchasingCaller } from './purchasing.base';
import { loadSupplier } from './purchasing.store';
import { supplierCredits, supplierFigures } from './supplier-balance.store';

@Injectable()
export class SupplierBalanceService extends PurchasingBase {
  getBalance(caller: PurchasingCaller, supplierId: string): Promise<Body> {
    return this.run(caller, async (client) => {
      await this.access(client, caller);
      const supplier = await loadSupplier(client, supplierId);
      const currencyCode = await tenantCurrencyCode(client, caller.tenantId);
      if (supplier === null || currencyCode === null) throw notFound();
      const reading = await supplierBalanceReadingState(client);
      const figures = await supplierFigures(client, supplier.id);
      return {
        supplierId: supplier.id,
        currencyCode,
        reading,
        erpnext: figures.read ? { balance: figures.balance, otherItemsAmount: figures.other_items } : null,
        credits: (await supplierCredits(client, supplier.id)).map((c) => ({
          returnId: c.id,
          businessDate: c.business_date,
          availableAmount: c.available,
        })),
        beforeBooksStart: {
          owedAmount: figures.before_owed,
          creditAmount: figures.before_credit,
          notCalculatedCount: figures.before_not_calculated,
        },
      };
    });
  }

  getReading(caller: PurchasingCaller): Promise<SupplierBalanceReadingState> {
    return this.run(caller, async (client) => {
      await this.access(client, caller);
      return supplierBalanceReadingState(client);
    });
  }

  /** Ask for a new reading, unless one is already awaited. */
  requestReading(caller: PurchasingCaller): Promise<SupplierBalanceReadingState> {
    return this.run(caller, async (client) => {
      await this.access(client, caller);
      const currencyCode = await tenantCurrencyCode(client, caller.tenantId);
      if (currencyCode === null) throw notFound();
      await requestSupplierBalanceReading(client, caller.tenantId, currencyCode);
      return supplierBalanceReadingState(client);
    });
  }
}
