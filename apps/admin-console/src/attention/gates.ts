/**
 * RT-1721 the role gates the Today workspace reads, in one place so `src/next` reaches them through
 * the neutral `attention` folder (D2) and imports no legacy feature. Each is a re-export of the
 * gate the owning screen already uses, so no rule is copied; `openShiftsAllowed` is the one new
 * gate, from the RT-1719 reading of Backend-Core (`ForceActionAccessGuard`). A gate here is a
 * navigation rule: the server stays the authority and a refusal omits the element.
 */
export { canSeeSystemDetail } from "@/context/effectiveRole";
export { canReadDevices } from "@/devices/deviceLogic";
export { canReadSales } from "@/sales/saleLogic";
export { canReadShiftCloses } from "@/shift-closes/shiftCloseLogic";
export { canReadStockDiscrepancies, statusView } from "@/stock-discrepancies/stockDiscrepancyLogic";
export { canReadLowStock } from "./lowStockLogic";
export { addDays } from "@/sales-daily/dailyLogic";
export type { SalesKpis } from "@/metrics/metricRegistry";

export type StoreAccess = "all" | "specific" | undefined;

/** The roles that open the console at all; anyone else gets the non-disclosing Today page. */
const TODAY_ROLES = ["owner", "tenant_admin", "store_manager"] as const;

export function canOpenToday(role: string | null | undefined): boolean {
  return (TODAY_ROLES as readonly string[]).includes(role ?? "");
}

/**
 * `GET /open-shifts/summary` admits an owner, or a tenant admin whose membership reaches all
 * stores (a platform admin reads as owner through `roleCodeOf`); everyone else gets the uniform
 * 404. The client knows `store_access_kind`, so it does not ask: the read is not made, and the
 * figure, the stale-shift row and the Shift column are omitted, never shown as zero.
 */
export function openShiftsAllowed(role: string | null | undefined, access: StoreAccess): boolean {
  return role === "owner" || (role === "tenant_admin" && access === "all");
}
