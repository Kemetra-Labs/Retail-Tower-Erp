import { useT } from "@/i18n";
import type { CountVarianceLine } from "@/lib/count-session-queries";
import type { ReactNode } from "react";
import { erpChangeKey, erpChangeNotice } from "./countLogic";

/**
 * RTV-41: what approving does to ERPNext's stock, where the variance does not say it. One wording for
 * the classic and VNext review; each passes its own class and quantity rendering.
 */
export function ErpChangeText({
  line,
  className,
  quantity,
}: Readonly<{
  line: CountVarianceLine;
  className: string;
  quantity: (value: string, unit: string) => ReactNode;
}>): React.JSX.Element | null {
  const t = useT();
  const notice = erpChangeNotice(line);
  if (!notice) return null;
  const n =
    notice.kind === "up" || notice.kind === "down"
      ? quantity(notice.quantity, line.stockingUnit)
      : null;
  return (
    <p className={className} data-testid="count-erp-change">
      {t.rich(erpChangeKey(notice), { n })}
    </p>
  );
}
