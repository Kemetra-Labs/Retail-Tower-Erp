import { useVatSettingQuery } from "@/lib/useVatSetting";
import type { SideView } from "./postingFailureLogic";

/**
 * RTV-135: whether a repair of these failed postings offers "read the VAT category again". Backend-Core
 * says so on the VAT setting: `lineTreatment` is there only while VAT per product is on. Only a sale
 * reads categories (a reversal copies its sale), so nothing is asked without a sale to repair.
 */
export function useVatPerProduct(tenantId: string | null, views: readonly SideView[]): boolean {
  const repairable = views.some(
    (v) => v.side === "sale" && v.kind === "detail" && v.workItemRef !== null,
  );
  const query = useVatSettingQuery(tenantId ?? "", repairable && Boolean(tenantId));
  return repairable && query.data?.kind === "ok" && query.data.setting.lineTreatment !== undefined;
}
