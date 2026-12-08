import {
  availabilityKey,
  statusBadgeClass,
  statusKey,
  trackingKey,
} from "@/catalog-core/catalogLogic";
/**
 * RT-1707 (Premium Living, DESIGN.md §14.6): the contextual product inspector of
 * the catalog list. It is optional and collapsible, and it reads only what the
 * list row already carries (`ConsoleCatalogProductSummary`): opening it makes no
 * request, and a closed inspector asks for nothing. It adds no action beyond a
 * link to the full, deep-linkable product page, which stays the place to edit,
 * retire and set a store's values. Price, availability and tax are the server's
 * values (the tenant's, and the store's resolved view when a store is in scope):
 * nothing is computed here.
 *
 * From 1280px it sits beside the list; below that it is a slide-over dialog
 * (the shared `Drawer`: Escape, focus trap, `aria-modal`), and a top-aligned
 * sheet at phone width (`premium-living.css`).
 */
import { Drawer } from "@/components/Drawer";
import { Icon } from "@/components/icons/Icon";
import { DateTime, Money, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { useId, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { Code } from "./CatalogResults";
import "./catalog-inspector.css";

/** The width from which the inspector sits beside the list instead of over it. */
const INLINE_QUERY = "(min-width: 1280px)";

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(INLINE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function inlineNow(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(INLINE_QUERY).matches;
}

/** True when the viewport is wide enough for the inspector to sit beside the list. */
function useInlineInspector(): boolean {
  return useSyncExternalStore(subscribe, inlineNow, () => false);
}

function PriceValue({
  money,
}: Readonly<{ money: CatalogProduct["defaultPrice"] }>): React.JSX.Element {
  const t = useT();
  if (!money) return <>{t("catalog.value.noPrice")}</>;
  return <Money value={money.amount} currency={money.currencyCode} className="catalog-nowrap" />;
}

function Fact({
  label,
  children,
}: Readonly<{ label: string; children: React.ReactNode }>): React.JSX.Element {
  return (
    <div className="catalog-inspector__fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function InspectorBody({
  product,
  storeInScope,
}: Readonly<{ product: CatalogProduct; storeInScope: boolean }>): React.JSX.Element {
  const t = useT();
  const view = storeInScope ? product.storeView : undefined;
  return (
    <>
      <p className="catalog-inspector__badges">
        <span className={statusBadgeClass(product.status)}>{t(statusKey(product.status))}</span>
        {view ? <span className="badge">{t(availabilityKey(view.effectiveActive))}</span> : null}
        {view?.hasOverride ? (
          <span className="badge">{t("catalog.availability.override")}</span>
        ) : null}
      </p>
      <dl className="catalog-inspector__facts">
        <Fact label={t("catalog.inspector.priceTenant")}>
          <PriceValue money={product.defaultPrice} />
        </Fact>
        {storeInScope ? (
          <Fact label={t("catalog.inspector.priceStore")}>
            {view ? <PriceValue money={view.effectivePrice} /> : <>—</>}
          </Fact>
        ) : null}
        <Fact label={t("catalog.detail.field.taxCategory")}>
          <Code value={product.taxCategory} />
        </Fact>
        {view ? (
          <Fact label={t("catalog.override.taxCategory")}>
            <Code value={view.effectiveTaxCategory} />
          </Fact>
        ) : null}
        <Fact label={t("catalog.detail.field.category")}>
          {product.categoryName ?? t("catalog.value.noCategory")}
        </Fact>
        <Fact label={t("catalog.detail.field.brand")}>
          {product.brandName ?? t("catalog.value.noBrand")}
        </Fact>
        <Fact label={t("catalog.detail.identifierType.sku")}>
          <Code value={product.primarySku} />
        </Fact>
        <Fact label={t("catalog.detail.identifierType.barcode")}>
          <Code value={product.primaryBarcode} />
        </Fact>
        <Fact label={t("catalog.detail.field.tracking")}>
          {t(trackingKey(product.trackingMode))}
        </Fact>
        <Fact label={t("catalog.detail.field.updatedAt")}>
          <DateTime value={product.updatedAt} className="catalog-nowrap" />
        </Fact>
      </dl>
      <Link to={`/catalog/products/${product.productId}`} className="btn-secondary">
        {t("catalog.inspector.fullPage")}
      </Link>
    </>
  );
}

interface CatalogInspectorProps {
  product: CatalogProduct;
  storeInScope: boolean;
  onClose: () => void;
}

/** The inspector for one list row: beside the list from 1280px, a dialog below. */
export function CatalogInspector({
  product,
  storeInScope,
  onClose,
}: Readonly<CatalogInspectorProps>): React.JSX.Element {
  const t = useT();
  const inline = useInlineInspector();
  const titleId = useId();
  if (!inline) {
    return (
      <Drawer title={product.name} scope={t("catalog.inspector.title")} onClose={onClose}>
        <InspectorBody product={product} storeInScope={storeInScope} />
      </Drawer>
    );
  }
  return (
    <aside className="section-panel catalog-inspector" aria-labelledby={titleId}>
      <header className="catalog-inspector__head">
        <div className="catalog-inspector__heading">
          <p className="catalog-inspector__kicker">{t("catalog.inspector.title")}</p>
          <h2 id={titleId} className="catalog-inspector__title">
            <bdi dir="auto">{product.name}</bdi>
          </h2>
        </div>
        <button
          type="button"
          className="btn-ghost"
          onClick={onClose}
          aria-label={t("common.close")}
        >
          <Icon name="close" size="sm" />
        </button>
      </header>
      <div className="catalog-inspector__body">
        <InspectorBody product={product} storeInScope={storeInScope} />
      </div>
    </aside>
  );
}
