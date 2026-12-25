/**
 * RTV-143 expired and near-expiry batches for Stock › Not selling: the computed safety findings
 * (`listInventorySafetyFindings`, not paged). The tenant's tracking summary only decides whether an
 * empty section is worth showing: it does not count retired products, whose expired batches can
 * still be in stock, so it never hides a finding or a failed read.
 */
import { datedFindings } from "@/lib/expiry";
import { type SafetyFindingList, listSafetyFindings } from "@/lib/tracking-queries";
import { safetyFindingsKey, useTrackedProductsQuery } from "@/lib/tracking-reads";
import { type InventoryScope, type ReadState, useInventoryRead } from "./inventoryRead";

export function useExpiringStock(scope: InventoryScope): {
  shown: boolean;
  findings: ReadState<SafetyFindingList>;
} {
  const tracked = useTrackedProductsQuery(scope.tenantId, true);
  const findings = useInventoryRead({
    queryKey: safetyFindingsKey(scope.tenantId, scope.activeStoreId),
    scope,
    load: listSafetyFindings,
  });
  const failed = Boolean(findings.error ?? findings.inlineError);
  const found = datedFindings(findings.data?.findings ?? [], scope.activeStoreId).length > 0;
  const shown = tracked.data === true || tracked.isError || failed || found;
  return { shown, findings };
}
