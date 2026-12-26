import { TaxCategoryLabel } from "@/components/TaxCategoryLabel";
import { useLocale } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { Link } from "react-router";
import { Ic } from "../icons";
import { dateTimeLabel } from "../today/format";
import { InspectorFrame } from "./InspectorFrame";
import { type ProductsCopy, trackingLabel } from "./copy";
import { productPath, storeValuesPath } from "./logic";
import { Availability, Price, StatusPill } from "./parts";

/**
 * RT-1735 the contextual inspector of the Catalog (RT-1734 D1, arrangement A). It reads only the row
 * already loaded (`ConsoleCatalogProductSummary`): opening it makes no request. Values are the
 * server's: the tenant's own, and with a store in scope the store's resolved `storeView`. From 1280px
 * it sits beside the list; below that it is a slide-over (`InspectorFrame`, shared with Unmatched).
 * Its action is the deep link to the product page; with a store in scope a second link opens that
 * page with its store values drawer (RT-1740), still with no request from the inspector.
 */
interface Props {
  c: ProductsCopy;
  product: CatalogProduct;
  storeInScope: boolean;
  onClose: () => void;
}

function StoreFacts({ c, product }: Readonly<{ c: ProductsCopy; product: CatalogProduct }>) {
  const view = product.storeView;
  if (!view) {
    return (
      <>
        <dt>{c.storePrice}</dt>
        <dd className="d-muted">{c.notKnown}</dd>
      </>
    );
  }
  return (
    <>
      <dt>{c.storePrice}</dt>
      <dd>
        <Price c={c} money={view.effectivePrice} />
      </dd>
      <dt>{c.availability}</dt>
      <dd>
        <Availability c={c} enabled={view.effectiveActive} />
        {view.hasOverride ? <span className="d-prod-tag">{c.storeValue}</span> : null}
      </dd>
      <dt>{c.tax}</dt>
      <dd>
        <TaxCategoryLabel value={view.effectiveTaxCategory} />
      </dd>
    </>
  );
}

function Facts({ c, product, storeInScope }: Readonly<Omit<Props, "onClose">>) {
  const locale = useLocale();
  return (
    <dl className="d-kv">
      <dt>{c.status}</dt>
      <dd>
        <StatusPill c={c} status={product.status} />
      </dd>
      <dt>{c.sku}</dt>
      <dd>
        {product.primarySku ? (
          <bdi dir="ltr" className="d-mono">
            {product.primarySku}
          </bdi>
        ) : (
          <span className="d-muted">{c.noCode}</span>
        )}
      </dd>
      <dt>{c.barcode}</dt>
      <dd>
        {product.primaryBarcode ? (
          <bdi dir="ltr" className="d-mono">
            {product.primaryBarcode}
          </bdi>
        ) : (
          <span className="d-muted">{c.noCode}</span>
        )}
      </dd>
      <dt>{c.category}</dt>
      <dd>{product.categoryName ? <bdi>{product.categoryName}</bdi> : c.noCategory}</dd>
      <dt>{c.brand}</dt>
      <dd>{product.brandName ? <bdi>{product.brandName}</bdi> : c.noBrand}</dd>
      <dt>{c.tenantPrice}</dt>
      <dd>
        <Price c={c} money={product.defaultPrice} />
      </dd>
      {storeInScope ? <StoreFacts c={c} product={product} /> : null}
      {storeInScope ? null : (
        <>
          <dt>{c.tax}</dt>
          <dd>
            <TaxCategoryLabel value={product.taxCategory} />
          </dd>
        </>
      )}
      <dt>{c.tracking}</dt>
      <dd>{trackingLabel(c, product.trackingMode)}</dd>
      <dt>{c.updatedAt}</dt>
      <dd>
        <span className="d-tnum">{dateTimeLabel(product.updatedAt, locale)}</span>
      </dd>
    </dl>
  );
}

export function Inspector({ c, product, storeInScope, onClose }: Readonly<Props>) {
  const id = product.productId;
  return (
    <InspectorFrame
      rowId={id}
      heading={
        <>
          <span className="d-sr">{c.inspectorTitle}: </span>
          <bdi dir="auto">{product.name}</bdi>
        </>
      }
      closeLabel={c.close}
      onClose={onClose}
      footer={
        <>
          <Link className="d-btn d-btn--primary" to={productPath(id)}>
            {c.openPage}
            <Ic name="arrow" size="sm" flip />
          </Link>
          {/* RT-1740: a link, not a read. The row holds resolved values for one store only; the
              raw values of every store come from the product page's one detail read. */}
          {storeInScope ? (
            <Link className="d-btn" to={storeValuesPath(id)}>
              {c.storeValuesOpen}
            </Link>
          ) : null}
        </>
      }
    >
      <Facts c={c} product={product} storeInScope={storeInScope} />
      {storeInScope ? null : <p className="d-muted d-prod-note">{c.allStoresNote}</p>}
      {storeInScope && product.storeView ? (
        <p className="d-muted d-prod-note">{c.enabledNote}</p>
      ) : null}
    </InspectorFrame>
  );
}
