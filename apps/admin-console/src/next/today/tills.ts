import type { DeviceHealthView } from "@/lib/device-health-queries";

/**
 * RT-1721 till counts from the device-health read. One vocabulary (Online, Delayed, Not sending
 * data, Not started yet) from the contract's `liveness`; `unknown` is "Not started yet", never
 * offline. The read is one page, so a further page reads as "at least" (`more`).
 */
export interface TillStats {
  online: number;
  total: number;
  /** Tills that are not sending data (liveness `offline`). */
  silent: number;
  more: boolean;
}

export function tillStats(
  devices: readonly DeviceHealthView[],
  more: boolean,
  storeId?: string,
): TillStats {
  const own = storeId ? devices.filter((d) => d.storeId === storeId) : devices;
  return {
    online: own.filter((d) => d.liveness === "online").length,
    total: own.length,
    silent: own.filter((d) => d.liveness === "offline").length,
    more,
  };
}
