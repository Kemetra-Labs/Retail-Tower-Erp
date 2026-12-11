import type { Store } from "@/lib/useStoreList";

/**
 * RT-1779 (N1) the pure rules of the Stores & team workspace (RT-1747 section 3). The server stays
 * the authority for every read: these only choose what to show.
 */

const NETWORK_BASE = "/next/network";
export const STORES_PATH = `${NETWORK_BASE}/stores`;
export const TEAM_PATH = `${NETWORK_BASE}/team`;
export const DEVICES_PATH = `${NETWORK_BASE}/devices`;
export const PAIRING_PATH = `${NETWORK_BASE}/pairing`;

export const storePath = (storeId: string): string =>
  `${STORES_PATH}/${encodeURIComponent(storeId)}`;

export const devicePath = (deviceId: string): string =>
  `${DEVICES_PATH}/${encodeURIComponent(deviceId)}`;

/** RT-1794 (N2): the Devices view filtered to one store, with the classic `?store=` name. */
export const devicesOf = (storeId: string): string =>
  `${DEVICES_PATH}?store=${encodeURIComponent(storeId)}`;

export type NetworkView = "stores" | "store" | "team" | "devices" | "device" | "pairing";

/**
 * No view in the URL is Stores (D2); a store id under Stores is its page, a device id under Devices
 * is the device's page; anything else is Stores.
 */
export function viewOf(urlView: string | undefined, item: string | undefined): NetworkView {
  if (urlView === "team") return "team";
  if (urlView === "pairing") return "pairing";
  if (urlView === "devices") return item ? "device" : "devices";
  if (urlView === "stores" && item) return "store";
  return "stores";
}

/**
 * D10: the Team read (`GET /tenants/:id/members`) serves the owner and the organization admin only
 * (`@RolesFromParam`). VNext does not offer the view to anyone else; the server still decides.
 */
export function canSeeTeam(role: string | null | undefined): boolean {
  return role === "owner" || role === "tenant_admin";
}

/** D10: store create and edit are served to the owner and the organization admin only. */
export function canWriteStores(role: string | null | undefined): boolean {
  return role === "owner" || role === "tenant_admin";
}

export type StoreState = "all" | "active" | "suspended";

export interface StoreFilters {
  q: string;
  state: StoreState;
}

export function storeFiltersOf(params: URLSearchParams): StoreFilters {
  const raw = params.get("state");
  return {
    q: params.get("q") ?? "",
    state: raw === "active" || raw === "suspended" ? raw : "all",
  };
}

export const isDefaultStoreFilters = (f: StoreFilters): boolean =>
  f.q.trim() === "" && f.state === "all";

/** A store with no `is_active` flag reads as active, exactly as the classic badge shows it. */
export const isSuspended = (s: Pick<Store, "is_active">): boolean => s.is_active === false;

/**
 * The roster is the tenant's whole list (unpaged), so filtering it here is a whole-set view, not a
 * page of a walk. The search matches the name or the code, ignoring case; the server's order holds.
 */
export function filterStores(rows: readonly Store[], f: StoreFilters): Store[] {
  const q = f.q.trim().toLocaleLowerCase();
  return rows.filter((s) => {
    if (f.state === "active" && isSuspended(s)) return false;
    if (f.state === "suspended" && !isSuspended(s)) return false;
    if (q === "") return true;
    return s.name.toLocaleLowerCase().includes(q) || s.code.toLocaleLowerCase().includes(q);
  });
}

/** The store-filter search params, keeping `sel` when asked. */
export function storeSearch(f: StoreFilters, sel: string | null): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q !== "") p.set("q", f.q);
  if (f.state !== "all") p.set("state", f.state);
  if (sel) p.set("sel", sel);
  return p;
}
