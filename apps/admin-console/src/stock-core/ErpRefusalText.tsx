import { useT } from "@/i18n";
import type { CountVarianceLine } from "@/lib/count-session-queries";
import type { ReactNode } from "react";

/** The two codes of a document ERPNext never answered for: it may have taken the line. */
const UNCERTAIN = new Set(["reconciliation_required", "retry_budget_exhausted"]);

/**
 * RTV-43: why ERPNext did not take a line of the count. One wording for the classic and VNext
 * review. The code and the message are the server's (credentials removed there); each passes its
 * own class and code rendering.
 */
export function ErpRefusalText({
  line,
  className,
  code,
}: Readonly<{
  line: CountVarianceLine;
  className: string;
  code: (value: string) => ReactNode;
}>): React.JSX.Element | null {
  const t = useT();
  const refusal = line.erpRefusal;
  if (!refusal) return null;
  return (
    <div className={className} data-testid="count-erp-refusal">
      <p>
        {t(
          UNCERTAIN.has(refusal.code) ? "counts.erpRefusal.uncertain" : "counts.erpRefusal.refused",
        )}
      </p>
      <p>
        <bdi dir="auto">{refusal.message}</bdi> {code(refusal.code)}
      </p>
      <p>{t("counts.erpRefusal.next")}</p>
    </div>
  );
}
