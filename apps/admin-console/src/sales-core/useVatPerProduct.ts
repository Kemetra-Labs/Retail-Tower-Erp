import { useVatSettingQuery } from "@/lib/useVatSetting";

/** `unread`: Backend-Core did not answer, so the person is told instead of losing the choice silently. */
export type VatPerProductState = "on" | "off" | "checking" | "unread";

/**
 * RTV-135: whether a repair offers "read the VAT category again". Backend-Core says so on the VAT
 * setting: `lineTreatment` is there only while VAT per product is on. The read is audited, so it is
 * made only once `ask` is true: the confirmation of a sale's repair is open (a reversal copies its
 * sale and reads no category).
 */
export function useVatPerProduct(
  tenantId: string | null,
  ask: boolean,
): { state: VatPerProductState; retry: () => void } {
  const enabled = ask && Boolean(tenantId);
  const query = useVatSettingQuery(tenantId ?? "", enabled, true);
  const retry = () => void query.refetch();
  if (!enabled) return { state: "off", retry };
  const read = query.data?.kind === "ok" ? query.data.setting : null;
  // "On" from before stays while it is read again; a kept "off" may be out of date, so it waits.
  if (read?.lineTreatment) return { state: "on", retry };
  if (query.isFetching) return { state: "checking", retry };
  return { state: read ? "off" : "unread", retry };
}
