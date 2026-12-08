import type { Deviation, StoreDeviations } from "@/catalog-core/catalogDetailLogic";
import { useId, useRef } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { Overlay, Scrim, useOverlayFocus } from "../ui";
import type { ProductsCopy } from "./copy";
import { Availability, Price, TaxCode } from "./parts";

/**
 * RT-1740 (Products S2, RT-1734 "store value drawer") the store values drawer, view only. It shows,
 * for each store the detail response names (the store in scope first), that store's own value
 * beside the organization value it replaces, raw, exactly as the product page's one detail read
 * returned it: `override ?? tenant` is never evaluated and opening the drawer makes no request.
 * There is no input and no save; the only change path is the role-gated link to the current
 * console. An end-edge drawer on a desktop and a full-width sheet on a phone, over a live backdrop:
 * a click there or Esc closes it and focus returns to what opened it.
 */
export type StoreName = (id: string) => string;

const FIELD_LABEL: Record<Deviation["field"], keyof ProductsCopy> = {
  availability: "availability",
  taxCategory: "tax",
  price: "price",
};

export const fieldLabel = (c: ProductsCopy, field: Deviation["field"]): string =>
  c[FIELD_LABEL[field]] as string;

function DeviationValue({
  c,
  d,
  side,
}: Readonly<{ c: ProductsCopy; d: Deviation; side: "override" | "tenant" }>) {
  if (d.field === "availability") return <Availability c={c} enabled={d[side]} />;
  if (d.field === "price") return <Price c={c} money={d[side]} />;
  return <TaxCode code={d[side]} />;
}

function StoreBlock({
  c,
  store,
  name,
  inView,
}: Readonly<{ c: ProductsCopy; store: StoreDeviations; name: string; inView: boolean }>) {
  return (
    <section className="d-prod-store" aria-label={name}>
      <h3 className="d-h3">
        <bdi>{name}</bdi>
        {inView ? <span className="d-prod-tag">{c.storeInView}</span> : null}
      </h3>
      {store.deviations.length === 0 ? (
        <p className="d-muted">{c.setsNothing}</p>
      ) : (
        <dl className="d-prod-devs">
          {store.deviations.map((d) => (
            <div key={d.field}>
              <dt>{fieldLabel(c, d.field)}</dt>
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
  );
}

interface Props {
  c: ProductsCopy;
  productName: string;
  /** Already ordered: the store in scope first. */
  stores: readonly StoreDeviations[];
  activeStoreId: string | null;
  storeName: StoreName;
  /** The role-gated "Set store values" link of the current console, or null. */
  classicHref: string | null;
  onClose: () => void;
}

export function StoreValuesDrawer({
  c,
  productName,
  stores,
  activeStoreId,
  storeName,
  classicHref,
  onClose,
}: Readonly<Props>): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const hid = useId();
  useOverlayFocus(ref, onClose, "[data-drawer-close]");
  const active = activeStoreId?.toLowerCase() ?? null;
  const anyAvailability = stores.some((s) => s.deviations.some((d) => d.field === "availability"));
  return (
    <Overlay>
      <Scrim onClose={onClose} />
      <div
        ref={ref}
        className="d-insp d-prod-drawer"
        // biome-ignore lint/a11y/useSemanticElements: a drawer is a positioned panel in the shell's overlay root, not a <dialog>; focus is trapped and restored by useOverlayFocus, as the shell's sheets.
        role="dialog"
        aria-modal="true"
        aria-labelledby={hid}
      >
        <div className="d-insp__h">
          <h2 id={hid}>
            {c.storeValues}
            <span className="d-prod-drawer__sub">
              <bdi dir="auto">{productName}</bdi>
            </span>
          </h2>
          <span className="sp" />
          <button
            type="button"
            data-drawer-close=""
            className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
            aria-label={c.close}
            onClick={onClose}
          >
            <Ic name="x" size="sm" />
          </button>
        </div>
        <div className="d-insp__b">
          <p className="d-muted">{c.storeValuesNote}</p>
          {stores.length === 0 ? <p className="d-muted">{c.noOverrides}</p> : null}
          {stores.map((s) => (
            <StoreBlock
              key={s.storeId}
              c={c}
              store={s}
              name={storeName(s.storeId)}
              inView={active !== null && s.storeId.toLowerCase() === active}
            />
          ))}
          {anyAvailability ? <p className="d-muted">{c.enabledNote}</p> : null}
        </div>
        <div className="d-insp__f d-prod-drawer__f">
          <span className="d-muted">{c.storeValuesViewOnly}</span>
          {classicHref ? (
            <Link className="d-btn d-btn--sm" to={classicHref}>
              {c.linkStoreValues}
            </Link>
          ) : null}
        </div>
      </div>
    </Overlay>
  );
}
