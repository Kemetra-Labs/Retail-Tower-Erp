/**
 * RTV-90: a supplier balance reading whose report lists the opening documents ERPNext holds, through the real feed.
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import { runWithTenantContext } from "@data-pulse-2/db";

import { requestSupplierBalanceReading, type OpeningDocument } from "../../../src/erp-sync";
import { ErpnextSupplierBalanceService } from "../../../src/erp-sync/erpnext-supplier-balance/erpnext-supplier-balance.service";
import type { PgTestEnv } from "../../_helpers/postgres-container";

/** Opens the request, so a test can change something before the answer. Returns how to answer it. */
export async function askErpnext(env: PgTestEnv, tenantId: string): Promise<(documents?: OpeningDocument[]) => Promise<void>> {
  await runWithTenantContext(env.app, { tenantId, isPlatformAdmin: false }, (c) => requestSupplierBalanceReading(c, tenantId, "EGP"));
  const feed = new ErpnextSupplierBalanceService(env.app);
  const [wanted] = await feed.pull(tenantId);
  return async (openingDocuments) => {
    await feed.report(tenantId, wanted!.requestRef, {
      outcome: "failed",
      failureCode: "read_failed",
      observedAt: new Date().toISOString(),
      ...(openingDocuments && { openingDocuments }),
    });
  };
}

export async function lookInErpnext(env: PgTestEnv, tenantId: string, documents: OpeningDocument[]): Promise<void> {
  await (await askErpnext(env, tenantId))(documents);
}
