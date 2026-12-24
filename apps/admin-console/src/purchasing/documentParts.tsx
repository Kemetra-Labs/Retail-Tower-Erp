/**
 * Purchasing document parts shared by the classic invoices and payments tabs. RT-1750 retired the
 * classic receive-goods tab (goods receipts are recorded in VNext Stock › Purchasing).
 */
import { useT } from "@/i18n";
import { useState } from "react";
import type { PurchasingOutlet } from "./PurchasingLayout";
import { Col, LineLeadCells, Money } from "./PurchasingParts";

export function useStoreChoice(
  scope: PurchasingOutlet,
  initial = "",
): [string, (id: string) => void] {
  const fallback = scope.activeStoreId ?? scope.stores[0]?.id ?? "";
  const [chosen, setChosen] = useState<string>(initial);
  return [chosen || fallback, setChosen];
}

/** The read-only lines of one document, for a detail drawer. */
export function DocumentLines({
  lines,
  currency,
}: Readonly<{
  lines: readonly {
    lineRef: string;
    productName: string;
    quantity: string;
    stockingUnit: string;
    unitCost: string;
    lineCost: string;
  }[];
  currency: string;
}>): React.JSX.Element {
  const t = useT();
  return (
    <table className="data-table">
      <caption className="sr-only">{t("purchasing.lines.title")}</caption>
      <thead>
        <tr>
          <Col k="purchasing.col.product" />
          <Col k="purchasing.col.quantity" num />
          <Col k="purchasing.col.unitCost" num />
          <Col k="purchasing.col.lineCost" num />
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.lineRef} className="data-table__row">
            <LineLeadCells line={l} />
            <td className="data-table__cell--num">
              <Money amount={l.unitCost} currency={currency} />
            </td>
            <td className="data-table__cell--num">
              <Money amount={l.lineCost} currency={currency} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
