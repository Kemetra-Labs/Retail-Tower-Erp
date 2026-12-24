/**
 * RTV-143 expired and near-expiry batches for Stock › Not selling: the computed safety findings
 * (`listInventorySafetyFindings`, not paged), asked only once the tenant's tracking summary has
 * answered that it has tracked products. A summary that failed does not hide the section: the
 * findings read then speaks for itself.
 */
import { type SafetyFindingList, listSafetyFindings } from "@/lib/tracking-queries";
import { safetyFindingsKey, useTrackedProductsQuery } from "@/lib/tracking-reads";
import { type InventoryScope, type ReadState, useInventoryRead } from "./inventoryRead";

export function useExpiringStock(scope: InventoryScope): {
  shown: boolean;
  findings: ReadState<SafetyFindingList>;
} {
  const tracked = useTrackedProductsQuery(scope.tenantId, true);
  const shown = tracked.data === true || tracked.isError;
  const findings = useInventoryRead({
    queryKey: safetyFindingsKey(scope.tenantId, scope.activeStoreId),
    scope: shown ? scope : { ...scope, tenantId: null },
    load: listSafetyFindings,
  });
  return { shown, findings };
}
