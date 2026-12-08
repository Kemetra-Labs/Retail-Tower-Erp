import {
  type StoreDeviations,
  identifierKey,
  storeDeviations,
} from "@/catalog-core/catalogDetailLogic";
import type { CatalogScope } from "@/catalog-core/useCatalog";
import { useCatalogProduct } from "@/catalog-core/useCatalogProduct";
import { useLocale } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { useEffect, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { type StoreName, StoreValuesDrawer, fieldLabel } from "../products/StoreValuesDrawer";
import { TrackingSection } from "../products/Tracking";
import { type ProductsCopy, trackingLabel } from "../products/copy";
import {
  PRODUCTS_BASE,
  type ProductLinkKey,
  STORE_VALUES_PARAM,
  STORE_VALUES_VALUE,
  orderStores,
  productLinks,
} from "../products/logic";
import { FailureView, Loading, Message, Price, StatusPill, TaxCode } from "../products/parts";
import { ScrollRegion } from "../table";
import { dateTimeLabel } from "../today/format";
import { Panel } from "../today/parts";
import { ClassicLinks } from "../workspace";

/**
 * RT-1735 the product page (RT-1734 S1): a deep link, a child of the workspace. ONE
 * `consoleGetCatalogProduct` read. It shows the tenant's facts, the active identifiers, and each
 * store's override as the raw deviation it is, beside the tenant value it replaces: a store value is
 * never computed (`override ?? tenant` is never evaluated; RT-752 D8). RT-1740 (S2): the store
 * values sit in a view-only drawer opened from the page (its state is `?panel=stores`, so the
 * inspector links straight to it with no request of its own), and owner and tenant admin get the
 * tracking profile from one read of its own. Every change is a role-gated link to the current console; a retired
 * product gets none. Store names come from the shell's own store list, asked for only when the
 * product names a store.
 */
interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
  /** A route id the API would accept, or null (then nothing is read). */
  productId: string | null;
}

const STORE_VALUES_OPENER = "d-prod-stores-open";
const STORE_VALUES_HEADING = "d-prod-stores-h";

function BackLink({ c }: Readonly<{ c: ProductsCopy }>) {
  return (
    <Link className="d-btn d-btn--text d-btn--sm d-prod-back" to={PRODUCTS_BASE}>
      {/* Back points against the reading direction: left in English, right in Arabic. */}
      <Ic name="arrow" size="sm" className="d-prod-backic" />
      {c.back}
    </Link>
  );
}

function Facts({ c, product }: Readonly<{ c: ProductsCopy; product: CatalogProductDetail }>) {
  const locale = useLocale();
  const s = product.summary;
  return (
    <Panel id="d-prod-facts-h" title={c.facts}>
      <dl className="d-kv d-prod-kv">
        <dt>{c.category}</dt>
        <dd>{s.categoryName ? <bdi>{s.categoryName}</bdi> : c.noCategory}</dd>
        <dt>{c.brand}</dt>
        <dd>{s.brandName ? <bdi>{s.brandName}</bdi> : c.noBrand}</dd>
        <dt>{c.tenantPrice}</dt>
        <dd>
          <Price c={c} money={s.defaultPrice} />
        </dd>
        <dt>{c.tax}</dt>
        <dd>
          <TaxCode code={s.taxCategory} />
        </dd>
        <dt>{c.tracking}</dt>
        <dd>{trackingLabel(c, s.trackingMode)}</dd>
        <dt>{c.expiry}</dt>
        <dd>{product.expiryRequired ? c.yes : c.no}</dd>
        <dt>{c.description}</dt>
        <dd>
          {product.description ? (
            <bdi dir="auto">{product.description}</bdi>
          ) : (
            <span className="d-muted">{c.noDescription}</span>
          )}
        </dd>
        <dt>{c.created}</dt>
        <dd>
          <span className="d-num">{dateTimeLabel(product.createdAt, locale)}</span>
        </dd>
        <dt>{c.updatedAt}</dt>
        <dd>
          <span className="d-num">{dateTimeLabel(s.updatedAt, locale)}</span>
        </dd>
      </dl>
    </Panel>
  );
}

function Identifiers({
  c,
  product,
  storeName,
}: Readonly<{ c: ProductsCopy; product: CatalogProductDetail; storeName: StoreName }>) {
  return (
    <Panel id="d-prod-ids-h" title={c.identifiers}>
      {product.identifiers.length === 0 ? (
        <p className="d-muted d-prod-pad">{c.noIdentifiers}</p>
      ) : (
        <ScrollRegion caption={c.identifiers}>
          <table className="d-table">
            <caption className="d-sr">{c.identifiers}</caption>
            <thead>
              <tr>
                <th>{c.idType}</th>
                <th>{c.idValue}</th>
                <th>{c.idStore}</th>
              </tr>
            </thead>
            <tbody>
              {product.identifiers.map((i) => (
                <tr key={identifierKey(i)}>
                  <td>{c.idTypeLabel(i.identifierType)}</td>
                  <td>
                    <bdi dir="ltr" className="d-mono">
                      {i.value}
                    </bdi>
                  </td>
                  <td className="d-prod-wrap">
                    {i.storeId ? <bdi>{storeName(i.storeId)}</bdi> : c.tenantWide}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
    </Panel>
  );
}

/**
 * RT-1740 (S2) the page's store values summary: which store sets which of its own values, and the
 * opener of the view-only drawer that shows them beside the organization value. Everything comes
 * from the one detail read already on screen.
 */
function StoreValues({
  c,
  stores,
  storeName,
  onOpen,
}: Readonly<{
  c: ProductsCopy;
  stores: readonly StoreDeviations[];
  storeName: StoreName;
  onOpen: () => void;
}>) {
  const opener =
    stores.length > 0 ? (
      <button
        type="button"
        id={STORE_VALUES_OPENER}
        className="d-btn d-btn--sm"
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        {c.storeValuesOpen}
      </button>
    ) : null;
  return (
    <Panel id={STORE_VALUES_HEADING} title={c.storeValues} aside={opener}>
      {stores.length === 0 ? (
        <p className="d-muted d-prod-pad">{c.noOverrides}</p>
      ) : (
        <ul className="d-lines d-prod-pad d-prod-storelist">
          {stores.map((s) => (
            <li key={s.storeId}>
              <span>
                <bdi>{storeName(s.storeId)}</bdi>
              </span>
              <span className="d-muted">
                {s.deviations.length === 0
                  ? c.setsNothing
                  : c.storeValuesSets(s.deviations.map((d) => fieldLabel(c, d.field)))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

const LINK_TEXT: Record<Exclude<ProductLinkKey, "stock">, keyof ProductsCopy> = {
  edit: "linkEdit",
  retire: "linkRetire",
  identifiers: "linkIdentifiers",
  storeValues: "linkStoreValues",
};

function ClassicActions({
  c,
  links,
  storeName,
}: Readonly<{ c: ProductsCopy; links: Array<[string, ProductLinkKey]>; storeName: string }>) {
  if (links.length === 0) return null;
  // Quiet text links, as on the Catalog; the destructive one (Retire) goes last.
  const ordered = [
    ...links.filter(([, k]) => k !== "retire"),
    ...links.filter(([, k]) => k === "retire"),
  ];
  return (
    <nav aria-label={c.pageClassic}>
      <ClassicLinks
        className="d-prod-actions"
        label={c.pageClassic}
        links={ordered.map(([to, key]) => [
          to,
          key === "stock" ? c.linkStock(storeName) : (c[LINK_TEXT[key]] as string),
        ])}
      />
    </nav>
  );
}

/** What the sections need beyond the product: the scope and the classic store-values link. */
interface SectionCtx {
  scope: CatalogScope;
  classicStoreValues: string | null;
}

function Sections({
  c,
  product,
  storeName,
  ctx,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  storeName: StoreName;
  ctx: SectionCtx;
}>) {
  const [params, setParams] = useSearchParams();
  const open = params.get(STORE_VALUES_PARAM) === STORE_VALUES_VALUE;
  const stores = orderStores(
    storeDeviations(product.storeOverrides, product.summary),
    ctx.scope.activeStoreId,
  );
  const navigate = useNavigate();
  // Opened by the page's own button: a history entry is pushed, so Back (a phone's back gesture)
  // closes the drawer, and closing it goes back one entry. Opened by a link (the inspector, a deep
  // link): closing replaces the URL and stays on the page.
  const pushed = useRef(false);
  // A Back traversal is pending: a second close (held Escape) must not go back past the page.
  const closing = useRef(false);
  const wasOpen = useRef(open);
  // After the drawer has unmounted (the router may commit the URL change later than the click), focus
  // goes to the opener, or the section heading when there is none. Not left to the overlay's own
  // restore: Safari does not focus a clicked button, so its captured invoker can be <body>.
  useEffect(() => {
    if (wasOpen.current && !open) {
      const target =
        document.getElementById(STORE_VALUES_OPENER) ??
        document.getElementById(STORE_VALUES_HEADING);
      if (target && !target.matches("button")) target.setAttribute("tabindex", "-1");
      target?.focus({ preventScroll: true });
    }
    if (!open) {
      pushed.current = false;
      closing.current = false;
    }
    wasOpen.current = open;
  }, [open]);
  const openDrawer = () => {
    const p = new URLSearchParams(params);
    p.set(STORE_VALUES_PARAM, STORE_VALUES_VALUE);
    pushed.current = true;
    setParams(p);
  };
  const closeDrawer = () => {
    if (closing.current) return;
    if (pushed.current) {
      closing.current = true;
      navigate(-1);
      return;
    }
    const p = new URLSearchParams(params);
    p.delete(STORE_VALUES_PARAM);
    setParams(p, { replace: true });
  };
  return (
    <>
      <Facts c={c} product={product} />
      <TrackingSection
        c={c}
        tenantId={ctx.scope.tenantId}
        memberRole={ctx.scope.role}
        productId={product.summary.productId}
      />
      <Identifiers c={c} product={product} storeName={storeName} />
      <StoreValues c={c} stores={stores} storeName={storeName} onOpen={openDrawer} />
      {open ? (
        <StoreValuesDrawer
          c={c}
          productName={product.summary.name}
          stores={stores}
          activeStoreId={ctx.scope.activeStoreId}
          storeName={storeName}
          classicHref={ctx.classicStoreValues}
          onClose={closeDrawer}
        />
      ) : null}
    </>
  );
}

/** Names from the shell's store list; mounted only when the product names a store. */
function NamedSections({
  c,
  product,
  fallback,
  ctx,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  fallback: StoreName;
  ctx: SectionCtx;
}>) {
  const { adapter } = useShell();
  const rows = adapter.useStores().rows;
  const storeName: StoreName = (id) => {
    const row = rows.find((r) => r.id.toLowerCase() === id.toLowerCase());
    return row?.name ?? fallback(id);
  };
  return <Sections c={c} product={product} storeName={storeName} ctx={ctx} />;
}

function Loaded({
  c,
  scope,
  product,
}: Readonly<{ c: ProductsCopy; scope: CatalogScope; product: CatalogProductDetail }>) {
  const { adapter } = useShell();
  const s = product.summary;
  const retired = s.status === "retired";
  const fallback: StoreName = (id) =>
    c.storeLabel(id === scope.activeStoreId ? scope.activeStoreName : null, id);
  const namesStores =
    product.storeOverrides.length > 0 || product.identifiers.some((i) => i.storeId !== null);
  const links = productLinks({
    role: scope.role,
    productId: s.productId,
    retired,
    storeId: scope.activeStoreId,
    allowed: adapter.allowedPaths,
  });
  const ctx: SectionCtx = {
    scope,
    classicStoreValues: links.find(([, k]) => k === "storeValues")?.[0] ?? null,
  };
  return (
    <>
      <div className="d-wshead d-prod-pagehead">
        <div>
          <h1>
            <bdi dir="auto">{s.name}</bdi>
          </h1>
          <div className="sub">
            <StatusPill c={c} status={s.status} />
          </div>
        </div>
      </div>
      {retired ? (
        <output className="d-linebanner">
          <Ic name="info" />
          <span>{c.retiredBanner}</span>
        </output>
      ) : null}
      <ClassicActions c={c} links={links} storeName={fallback(scope.activeStoreId ?? "")} />
      {namesStores ? (
        <NamedSections c={c} product={product} fallback={fallback} ctx={ctx} />
      ) : (
        <Sections c={c} product={product} storeName={fallback} ctx={ctx} />
      )}
    </>
  );
}

export function ProductPage({ c, scope, productId }: Readonly<Props>): React.JSX.Element {
  const read = useCatalogProduct(scope.tenantId, productId);
  let body: React.ReactNode;
  if (productId === null) {
    body = <Message title={c.notAvailableTitle} body={c.notAvailableBody} />;
  } else if (read.isLoading) {
    body = <Loading c={c} height={360} />;
  } else if (read.error) {
    body = <FailureView c={c} failure={read.error} retry={read.retry} />;
  } else if (read.product) {
    body = <Loaded c={c} scope={scope} product={read.product} />;
  } else {
    body = null;
  }
  // The loaded page is headed by the product's name; every other state by the workspace's.
  const named = productId !== null && read.product !== undefined && !read.error;
  return (
    <div className="d-stack">
      <BackLink c={c} />
      {named ? null : (
        <div className="d-wshead">
          <h1>{c.title}</h1>
        </div>
      )}
      {body}
    </div>
  );
}
