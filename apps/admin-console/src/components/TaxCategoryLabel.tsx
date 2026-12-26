import { useT } from "@/i18n";
import { isTaxCategory, taxCategoryKey } from "@/lib/tax-category";

/** A tax category in words. Text from before the fixed list is shown beside "not decided yet". */
export function TaxCategoryLabel({ value }: Readonly<{ value: string }>): React.JSX.Element {
  const t = useT();
  const label = t(taxCategoryKey(value));
  if (isTaxCategory(value)) return <bdi>{label}</bdi>;
  return (
    <span>
      {label} ({t.rich("catalog.tax.oldText", { text: <bdi>{value}</bdi> })})
    </span>
  );
}
