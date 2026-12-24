import { trimQuantity } from "@/attention/lowStockLogic";
import { useT } from "@/i18n";

function Unknown(): React.JSX.Element {
  const t = useT();
  return <span className="d-muted">{t("reorder.unknown")}</span>;
}

/** A served quantity, trimmed of trailing zeros for display only, in the row's stocking unit. */
export function Qty({
  value,
  unit,
}: Readonly<{ value: string | null; unit?: string | null }>): React.JSX.Element {
  if (value === null) return <Unknown />;
  return (
    <>
      <bdi dir="ltr" className="d-num">
        {trimQuantity(value)}
      </bdi>
      {unit ? <span className="d-muted"> {unit}</span> : null}
    </>
  );
}
