import type { Deviation, StoreDeviations } from "@/catalog-core/catalogDetailLogic";
import { type MutableRefObject, type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../ui";
import { Sheet } from "./Sheet";
import type { ProductsCopy } from "./copy";
import { Availability, Price, TaxCode } from "./parts";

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
  return <TaxCode code={d[side]} />;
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

/** After a store's form closes, focus goes back to what opened it (or the drawer's close button). */
function useReturnFocus(editingId: string | null): void {
  const last = useRef<string | null>(editingId);
  useEffect(() => {
    const left = last.current;
    last.current = editingId;
    if (left === null || editingId !== null) return;
    const opener =
      [...document.querySelectorAll<HTMLElement>("[data-store-change]")].find(
        (el) => el.dataset.storeChange === left,
      ) ??
      document.querySelector<HTMLElement>("[data-store-new]") ??
      document.querySelector<HTMLElement>(".d-prod-drawer [data-drawer-close]");
    opener?.focus();
  }, [editingId]);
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
  const newForActive =
    editing && open !== null && !activeListed && open.toLowerCase() === active
      ? editing.render(open, storeName(open), done)
      : null;
  return (
    <Sheet
      title={c.storeValues}
      productName={productName}
      closeLabel={c.close}
      onClose={requestClose}
      footer={editing?.writable ? null : <span className="d-muted">{c.storeValuesViewOnly}</span>}
    >
      <p className="d-muted">{c.storeValuesNote}</p>
      {writable && open === null && activeStoreId && !activeListed ? (
        <Button data-store-new="" onClick={() => setOpen(activeStoreId)}>
          {c.setForStore(storeName(activeStoreId))}
        </Button>
      ) : null}
      {writable && !activeStoreId ? <p className="d-muted">{c.chooseStore}</p> : null}
      {newForActive}
      {stores.length === 0 && newForActive === null ? (
        <p className="d-muted">{c.noOverrides}</p>
      ) : null}
      {stores.map(
        (s) =>
          editorFor(s.storeId) ?? (
            <StoreBlock
              key={s.storeId}
              c={c}
              store={s}
              name={storeName(s.storeId)}
              inView={active !== null && s.storeId.toLowerCase() === active}
              onChange={writable && open === null ? () => setOpen(s.storeId) : null}
            />
          ),
      )}
      {anyAvailability ? <p className="d-muted">{c.enabledNote}</p> : null}
    </Sheet>
  );
}
