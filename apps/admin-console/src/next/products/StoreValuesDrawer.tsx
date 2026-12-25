import type { Deviation, StoreDeviations } from "@/catalog-core/catalogDetailLogic";
import { TaxCategoryLabel } from "@/components/TaxCategoryLabel";
import { type MutableRefObject, type ReactNode, useEffect, useRef, useState } from "react";
import { Sheet } from "../panel/Sheet";
import { Button } from "../ui";
import type { ProductsCopy } from "./copy";
import { Availability, Price } from "./parts";

/**
 * RT-1740 (Products S2, RT-1734 "store value drawer") the store values drawer, view only. It shows,
 * for each store the detail response names (the store in scope first), that store's own value
 * beside the organization value it replaces, raw, exactly as the product page's one detail read
 * returned it: `override ?? tenant` is never evaluated and opening the drawer makes no request.
 * RT-1741 (S3b): a person who may set store values changes them here, one store at a time (see
 * StoreEditor): each store has a Change button, and the store in scope gets "Set values" when it
 * has none yet (new values only for the store in scope). An end-edge drawer on a desktop and a full-width sheet on a phone, over a live backdrop:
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
  return <TaxCategoryLabel value={d[side]} />;
}

function StoreBlock({
  c,
  store,
  name,
  inView,
  onChange,
}: Readonly<{
  c: ProductsCopy;
  store: StoreDeviations;
  name: string;
  inView: boolean;
  onChange: (() => void) | null;
}>) {
  return (
    <section className="d-prod-store" aria-label={name}>
      <h3 className="d-h3">
        <bdi>{name}</bdi>
        {inView ? <span className="d-prod-tag">{c.storeInView}</span> : null}
        {onChange ? (
          <>
            <span className="sp" />
            <Button size="sm" data-store-change={store.storeId} onClick={onChange}>
              {c.changeStore}
              <span className="d-sr"> {name}</span>
            </Button>
          </>
        ) : null}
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

/** Store values editing, for a person who may set them. */
export interface StoreEditing {
  /** New changes may start (the product is not retired). */
  writable: boolean;
  /** The store whose form is open, if any (a form brought back by Back starts open). */
  initial: string | null;
  /** The open form registers how to leave it: `then` runs once it is left (asking first if dirty). */
  guard: MutableRefObject<((then: () => void) => void) | null>;
  render: (storeId: string, storeName: string, done: () => void) => ReactNode;
}

interface Props {
  c: ProductsCopy;
  productName: string;
  /** Already ordered: the store in scope first. */
  stores: readonly StoreDeviations[];
  activeStoreId: string | null;
  storeName: StoreName;
  /** Null: view only. */
  editing: StoreEditing | null;
  onClose: () => void;
}

const changeButtonOf = (storeId: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[data-store-change]")].find(
    (el) => el.dataset.storeChange === storeId,
  );

/**
 * After a store's form closes, focus goes back to what opened it: that store's Change, else "Set
 * values" or the drawer's close button. A first save adds the store's block a moment after the form
 * closes (the page's detail updates after the command's answer), so focus moves on to the new
 * Change once it appears, unless the person has already moved it.
 */
function useReturnFocus(editingId: string | null): void {
  const last = useRef<string | null>(editingId);
  const pending = useRef<{ id: string; at: HTMLElement | null } | null>(null);
  useEffect(() => {
    const left = last.current;
    last.current = editingId;
    if (editingId !== null) {
      pending.current = null;
      return;
    }
    if (left !== null) {
      const at =
        changeButtonOf(left) ??
        document.querySelector<HTMLElement>("[data-store-new]") ??
        document.querySelector<HTMLElement>(".d-prod-drawer [data-drawer-close]");
      at?.focus();
      pending.current = changeButtonOf(left) ? null : { id: left, at: at ?? null };
      return;
    }
    const p = pending.current;
    if (!p) return;
    const target = changeButtonOf(p.id);
    const lost = document.activeElement === document.body || document.activeElement === p.at;
    if (target && lost) {
      target.focus();
      pending.current = null;
    }
  });
}

export function StoreValuesDrawer({
  c,
  productName,
  stores,
  activeStoreId,
  storeName,
  editing,
  onClose,
}: Readonly<Props>): React.JSX.Element {
  const active = activeStoreId?.toLowerCase() ?? null;
  const [open, setOpen] = useState<string | null>(editing?.initial ?? null);
  useReturnFocus(open);
  const anyAvailability = stores.some((s) => s.deviations.some((d) => d.field === "availability"));
  const writable = editing?.writable === true;
  const activeListed = stores.some((s) => s.storeId.toLowerCase() === active);
  const requestClose = () => {
    const guard = editing?.guard.current;
    if (open !== null && guard) guard(onClose);
    else onClose();
  };
  const done = () => setOpen(null);
  const editorFor = (id: string) =>
    editing && open !== null && open.toLowerCase() === id.toLowerCase()
      ? editing.render(open, storeName(open), done)
      : null;
  // The open form when its store is not listed: new values for the store in scope, or a store whose
  // values went meanwhile (a Reload), so the form and its Cancel stay reachable.
  const openListed =
    open !== null && stores.some((s) => s.storeId.toLowerCase() === open.toLowerCase());
  const newForActive =
    editing && open !== null && !openListed ? editing.render(open, storeName(open), done) : null;
  return (
    <Sheet
      title={c.storeValues}
      productName={productName}
      closeLabel={c.close}
      onClose={requestClose}
      footer={
        editing?.writable || open !== null ? null : (
          <span className="d-muted">{c.storeValuesViewOnly}</span>
        )
      }
    >
      <p className="d-muted">{c.storeValuesNote}</p>
      {writable && open === null && activeStoreId && !activeListed ? (
        <Button data-store-new="" onClick={() => setOpen(activeStoreId)}>
          {c.setForStore(storeName(activeStoreId))}
        </Button>
      ) : null}
      {writable && !activeStoreId ? <p className="d-muted">{c.chooseStore}</p> : null}
      {stores.length === 0 && newForActive === null ? (
        <p className="d-muted">{c.noOverrides}</p>
      ) : null}
      {/* One list, keyed by store: the form for new values stays the same form once its store is listed. */}
      {[
        newForActive,
        ...stores.map(
          (s) =>
            editorFor(s.storeId) ?? (
              <StoreBlock
                key={s.storeId.toLowerCase()}
                c={c}
                store={s}
                name={storeName(s.storeId)}
                inView={active !== null && s.storeId.toLowerCase() === active}
                onChange={writable && open === null ? () => setOpen(s.storeId) : null}
              />
            ),
        ),
      ]}
      {anyAvailability ? <p className="d-muted">{c.enabledNote}</p> : null}
    </Sheet>
  );
}
