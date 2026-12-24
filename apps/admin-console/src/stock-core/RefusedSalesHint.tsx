import { useT } from "@/i18n";
import { Link } from "react-router";
import { canOpenRefusedSales, mayHoldRefusedSale } from "./countLogic";

/**
 * RTV-38: what to do when a till blocks a count although it has synced. The server uses one reason
 * for a till that still has work to send and for a refused sale still open in the sale quarantine,
 * so the text covers both. Only an owner or a tenant admin can open the refused sales; anyone else
 * is told whom to ask. Both consoles show it under the blocking devices.
 */
export function RefusedSalesHint({
  devices,
  role,
}: Readonly<{
  devices: readonly { reason: string }[];
  role: string | null | undefined;
}>): React.JSX.Element | null {
  const t = useT();
  if (!mayHoldRefusedSale(devices)) return null;
  return (
    <p data-testid="count-refused-sales">
      {canOpenRefusedSales(role) ? (
        <>
          {t("counts.cut.refusedSales.act")}{" "}
          <Link to="/next/books/refused">{t("counts.cut.refusedSales.link")}</Link>
        </>
      ) : (
        t("counts.cut.refusedSales.ask")
      )}
    </p>
  );
}
