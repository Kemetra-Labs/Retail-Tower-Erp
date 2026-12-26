import { formatMoney } from "@/i18n/format";
import { Bars } from "../network/Barcode";
import { LAYOUTS, type Label, type LayoutId, labelBars, pagesOf } from "./labelsLogic";

/**
 * One label. The bars are data, not an icon; a code that cannot be drawn readably on this paper is
 * printed as its number alone, never as bars.
 */
function ShelfLabel({ label, layout }: Readonly<{ label: Label; layout: LayoutId }>) {
  const modules = labelBars(label.barcode, LAYOUTS[layout]);
  return (
    <div className="d-label">
      <bdi dir="auto" className="d-label-name">
        {label.name}
      </bdi>
      <bdi dir="ltr" className="d-label-price">
        {formatMoney(label.price.amount, label.price.currencyCode)}
      </bdi>
      {modules ? <Bars className="d-label-bars" modules={modules} stretch /> : null}
      <bdi dir="ltr" className="d-label-code">
        {label.barcode}
      </bdi>
    </div>
  );
}

/** The labels page by page, the same on screen and on paper. */
export function LabelPages({
  labels,
  layout,
}: Readonly<{ labels: readonly Label[]; layout: LayoutId }>) {
  return (
    <>
      {pagesOf(labels, LAYOUTS[layout]).map((page, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: pages have no identity but their order
          key={index}
          className={`d-label-page d-label-page--${layout}`}
        >
          {page.map((label, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: copies of one label are identical
            <ShelfLabel key={at} label={label} layout={layout} />
          ))}
        </div>
      ))}
    </>
  );
}
