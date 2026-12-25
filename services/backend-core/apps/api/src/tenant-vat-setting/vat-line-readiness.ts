/**
 * RTV-133: what is still open before VAT per product can work for the tenant (`tenant-vat-setting.openapi.yaml`
 * 1.1.0-draft `LineTreatmentReadiness`). Shown, and asked for before "VAT registered" is turned on, only while
 * `RT_VAT_LINE_TREATMENT_ENABLED` is on. Runs on the caller's tenant transaction.
 */
import type { PoolClient } from "pg";

import { countProductsWithoutVatCategory, type ProductsWithoutVatCategory } from "../catalog";
import { countWaitingSales, type WaitingSales } from "../erp-sync";
import { stockHoldingStoreIds } from "../stores";

export interface LineTreatmentReadiness {
  readonly productsWithoutCategory: ProductsWithoutVatCategory;
  readonly waitingSales: WaitingSales;
}

/** The products some branch carries without a category that can be posted. A suspended branch can still send sales. */
export async function productsWithoutCategory(client: PoolClient, tenantId: string): Promise<ProductsWithoutVatCategory> {
  return countProductsWithoutVatCategory(client, tenantId, await stockHoldingStoreIds(client, tenantId));
}

export async function readLineTreatmentReadiness(client: PoolClient, tenantId: string): Promise<LineTreatmentReadiness> {
  return {
    productsWithoutCategory: await productsWithoutCategory(client, tenantId),
    waitingSales: await countWaitingSales(client, tenantId),
  };
}
