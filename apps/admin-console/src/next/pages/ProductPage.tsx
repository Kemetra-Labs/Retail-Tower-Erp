import { type Deviation, identifierKey, storeDeviations } from "@/catalog-core/catalogDetailLogic";
import type { CatalogScope } from "@/catalog-core/useCatalog";
import { useCatalogProduct } from "@/catalog-core/useCatalogProduct";
import { useLocale } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { type ProductsCopy, trackingLabel } from "../products/copy";
import { PRODUCTS_BASE, type ProductLinkKey, productLinks } from "../products/logic";
import {
  Availability,
  FailureView,
  Loading,
  Message,
  Price,
  StatusPill,
  TaxCode,
} from "../products/parts";
import { ScrollRegion } from "../table";
import { dateTimeLabel } from "../today/format";
import { Panel } from "../today/parts";
import { ClassicLinks } from "../workspace";

/**
 * RT-1735 the product page (RT-1734 S1): a deep link, a child of the workspace. ONE
 * `consoleGetCatalogProduct` read. It shows the tenant's facts, the active identifiers, and each
 * store's override as the raw deviation it is, beside the tenant value it replaces: a store value is
 * never computed (`override ?? tenant` is never evaluated; RT-752 D8). No tracking profile in S1
 * (deferred to S2, owner D8). Every change is a role-gated link to the current console; a retired
 * product gets none. Store names come from the shell's own store list, asked for only when the
 * product names a store.
 */
interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
  /** A route id the API would accept, or null (then nothing is read). */
  productId: string | null;
}

type StoreName = (id: string) => string;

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

function DeviationValue({
  c,
  d,
  side,
}: Readonly<{ c: ProductsCopy; d: Deviation; side: "override" | "tenant" }>) {
  if (d.field === "availability") return <Availability c={c} enabled={d[side]} />;
  if (d.field === "price") return <Price c={c} money={d[side]} />;
  return <TaxCode code={d[side]} />;
}

const FIELD_LABEL: Record<Deviation["field"], keyof ProductsCopy> = {
  availability: "availability",
  taxCategory: "tax",
  price: "price",
};

function StoreValues({
  c,
  product,
  storeName,
}: Readonly<{ c: ProductsCopy; product: CatalogProductDetail; storeName: StoreName }>) {
  const stores = storeDeviations(product.storeOverrides, product.summary);
  return (
    <Panel id="d-prod-stores-h" title={c.storeValues}>
      <p className="d-muted d-prod-pad">{c.storeValuesNote}</p>
      {stores.length === 0 ? <p className="d-muted d-prod-pad">{c.noOverrides}</p> : null}
      {stores.map((s) => (
        <section key={s.storeId} className="d-prod-store" aria-label={storeName(s.storeId)}>
          <h3 className="d-h3">
            <bdi>{storeName(s.storeId)}</bdi>
          </h3>
          {s.deviations.length === 0 ? (
            <p className="d-muted">{c.setsNothing}</p>
          ) : (
            <dl className="d-prod-devs">
              {s.deviations.map((d) => (
                <div key={d.field}>
                  <dt>{c[FIELD_LABEL[d.field]] as string}</dt>
                  <dd>
                    <span className="d-muted">{c.storeSets}: </span>
                    <DeviationValue c={c} d={d} side="override" />
                  </dd>
                  <dd>
                    <span className="d-muted">{c.tenantHas}: </span>
                    <DeviationValue c={c} d={d} side="tenant" />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      ))}
      {stores.some((s) => s.deviations.some((d) => d.field === "availability")) ? (
        <p className="d-muted d-prod-pad">{c.enabledNote}</p>
      ) : null}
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

function Sections({
  c,
  product,
  storeName,
}: Readonly<{ c: ProductsCopy; product: CatalogProductDetail; storeName: StoreName }>) {
  return (
    <>
      <Facts c={c} product={product} />
      <Identifiers c={c} product={product} storeName={storeName} />
      <StoreValues c={c} product={product} storeName={storeName} />
    </>
  );
}

/** Names from the shell's store list; mounted only when the product names a store. */
function NamedSections({
  c,
  product,
  fallback,
}: Readonly<{ c: ProductsCopy; product: CatalogProductDetail; fallback: StoreName }>) {
  const { adapter } = useShell();
  const rows = adapter.useStores().rows;
  const storeName: StoreName = (id) => {
    const row = rows.find((r) => r.id.toLowerCase() === id.toLowerCase());
    return row?.name ?? fallback(id);
  };
  return <Sections c={c} product={product} storeName={storeName} />;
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
        <NamedSections c={c} product={product} fallback={fallback} />
      ) : (
        <Sections c={c} product={product} storeName={fallback} />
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
