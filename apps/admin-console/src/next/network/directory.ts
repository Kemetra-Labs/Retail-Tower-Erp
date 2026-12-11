import { isValidZone } from "@/i18n/format";
import { type Store, useStoreList } from "@/lib/useStoreList";
import { useMemo } from "react";

/**
 * RT-1794 (N2) the tenant roster as a lookup for the device views (moved out of `Devices.tsx`, so
 * the pairing list and the device page do not depend on that view): store names and zones by id.
 */
export interface Directory {
  ready: boolean;
  stores: readonly Store[];
  nameOf: (id: string) => string | undefined;
  /** The store's zone when it is a zone the formatter knows; otherwise undefined (times are UTC). */
  zoneOf: (id: string) => string | undefined;
}

/** The tenant roster as a lookup; it settles when the read answers either way. */
export function useDirectory(tenantId: string | null): Directory {
  const list = useStoreList(tenantId);
  const stores = list.result?.kind === "rows" ? list.result.rows : EMPTY;
  const byId = useMemo(() => new Map(stores.map((s) => [s.id, s])), [stores]);
  return {
    ready: !list.isLoading,
    stores,
    nameOf: (id) => byId.get(id)?.name,
    zoneOf: (id) => {
      const zone = byId.get(id)?.timezone;
      return zone && isValidZone(zone) ? zone : undefined;
    },
  };
}

const EMPTY: readonly Store[] = [];
