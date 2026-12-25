/**
 * RTV-147 hooks of the item setup page, on the ERPNext mapping hooks (`useErpMappings`): reads are
 * not retried, a write runs once from an explicit click, and after a success, a 404, a 409 or an
 * unknown outcome everything under the tenant's mappings is read again. The keys sit under the
 * mappings' own, because a confirmed or retired link also moves a product here.
 */
import {
  type ItemSetup,
  type ItemSetupProduct,
  consoleAskItemSetupAgain,
  consoleChooseItemSetupUnit,
  consoleGetItemSetup,
  consoleListItemSetupProducts,
  consoleSetItemSetupMode,
  platformApproveItemCreation,
} from "@/lib/item-setup-queries";
import {
  type ListView,
  type RecordView,
  mappingQueryKeys,
  useKeysetList,
  useMappingMutation,
  useMappingRecord,
} from "@/lib/useErpMappings";
import type { SetupFilter } from "./itemSetupLogic";

const setupKey = (tenantId: string) => [...mappingQueryKeys.all(tenantId), "setup"] as const;

export function useItemSetup(tenantId: string): RecordView<ItemSetup> {
  return useMappingRecord("readSetup", setupKey(tenantId), true, () =>
    consoleGetItemSetup(tenantId),
  );
}

export function useItemSetupProducts(
  tenantId: string,
  filter: SetupFilter,
): ListView<ItemSetupProduct> {
  return useKeysetList({
    op: "listSetup",
    queryKey: [...setupKey(tenantId), "products", filter.status ?? "", filter.reason ?? ""],
    enabled: true,
    load: (cursor) =>
      consoleListItemSetupProducts(tenantId, { ...filter, ...(cursor ? { cursor } : {}) }),
    idOf: (row) => row.productId,
  });
}

export function useSetItemSetupMode(tenantId: string) {
  return useMappingMutation(tenantId, "setSetupMode", (mode: "off" | "check") =>
    consoleSetItemSetupMode(tenantId, mode),
  );
}

export function useApproveItemCreation(tenantId: string) {
  return useMappingMutation(tenantId, "approveCreation", (_: "create") =>
    platformApproveItemCreation(tenantId),
  );
}

export function useAskItemSetupAgain(tenantId: string) {
  return useMappingMutation(tenantId, "askSetupAgain", (productIds: string[]) =>
    consoleAskItemSetupAgain(tenantId, productIds),
  );
}

export interface UnitChoice {
  productIds: string[];
  unit: string;
}

export function useChooseItemSetupUnit(tenantId: string) {
  return useMappingMutation(tenantId, "chooseSetupUnit", (v: UnitChoice) =>
    consoleChooseItemSetupUnit(tenantId, v.productIds, v.unit),
  );
}
