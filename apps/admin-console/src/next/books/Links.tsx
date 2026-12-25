import { useT } from "@/i18n";
import type { ErpnextItemMapping } from "@/lib/erp-mapping-queries";
import { parseStateFilter, sourceKey, stateView } from "@/lib/erpMappingLogic";
import {
  type VersionedTarget,
  useConfirmItemMapping,
  useItemMappings,
  useRetireItemMapping,
  useSuggestItemMapping,
} from "@/lib/useErpMappings";
import { type ProductNames, useProductNames } from "@/lib/useProductNames";
import { useState } from "react";
import { usePanel } from "../panel/usePanel";
import type { SetParams } from "../panel/useSetParams";
import { FilterSelect } from "../sales/writeParts";
import type { ScopeStoreRow } from "../types";
import { Button } from "../ui";
import { Transit, Warehouses } from "./LinkPlaces";
import {
  EMPTY_ITEM,
  type ItemDraft,
  LINK_ITEM,
  LINK_STORE,
  LINK_TRANSIT,
  SuggestSheet,
} from "./LinkSheets";
import {
  ITEMS_H,
  ITEM_OPENER,
  LinkDialog,
  type LinkWrite,
  type LinksPanel,
  STORE_OPENER,
  TRANSIT_H,
  TRANSIT_OPENER,
  WH_H,
  cursorOf,
  isFinal,
  useLinkWrite,
} from "./LinkWrites";
import { QueueBody } from "./Queue";
import { useFocusHeadingWhenLost } from "./Writes";
import type { BooksCopy } from "./copy";
import { BooksPanel, Mono, StatusPill, When } from "./parts";

/**
 * RT-1787 (Books B2) the Links view (RT-1746 plan 2.2, 3.1): the tenant's ERPNext item links
 * (`?state=suggested|confirmed`), store warehouses and the transit warehouse, on the classic reads
 * (`lib/useErpMappings`). Ids and references are shown as received, direction-isolated; a warehouse
 * link for a store outside the caller's list reads "unknown store" with its id.
 *
 * RT-1789 (Books W2) adds the classic writes: suggest an item link (`?panel=link-item`, the product
 * from the catalog picker), confirm (a suggested link only) and retire it; link a store's warehouse
 * (`?panel=link-store`) and retire it; set (`?panel=link-transit`) and retire the transit warehouse.
 * A row action asks in a dialog that names the link and says whether it can be undone; each write
 * sends the version on screen. The writes are held by their section, so an answer outlives its
 * dialog or Sheet; a lifecycle value this build does not know offers nothing.
 */
export interface LinksProps {
  c: BooksCopy;
  tenantId: string | null;
  stores: readonly ScopeStoreRow[];
  /** Whether the caller's store list was read (a warehouse can be linked only then). */
  storesState?: "loading" | "ready" | "error";
  params: URLSearchParams;
  set: SetParams;
  /** RTV-120: a store-limited member; the transit warehouse is read only. */
  limited?: boolean;
}

type ItemAsk = { kind: "confirm" | "retire"; row: ErpnextItemMapping };

/**
 * RT-1805: a product reads by its catalog name first; its id stays as secondary machine text. A
 * name that is not read (yet, or at all) leaves the id alone, never a guess.
 */
function ProductRef({
  id,
  names,
  nameOnly = false,
}: Readonly<{ id: string; names: ProductNames; nameOnly?: boolean }>) {
  const name = names.nameOf(id);
  if (!name) return <Mono value={id} />;
  // In a sentence the name is enough: the row behind the dialog still shows the id.
  if (nameOnly) return <bdi>{name}</bdi>;
  return (
    <>
      <bdi>{name}</bdi> <Mono value={id} />
    </>
  );
}

function ItemRow({
  row,
  names,
  onAsk,
}: Readonly<{
  row: ErpnextItemMapping;
  names: ProductNames;
  onAsk: (ask: ItemAsk) => void;
}>) {
  const t = useT();
  const source = sourceKey(row.suggestion_source);
  const state = stateView(row.state);
  return (
    <tr>
      <td className="em">
        <ProductRef id={row.tenant_product_id} names={names} />
      </td>
      <td>
        <Mono value={row.erpnext_item_ref} />
      </td>
      <td>
        <StatusPill view={state} />
      </td>
      <td className="d-hide-sm">{source ? t(source) : <Mono value={row.suggestion_source} />}</td>
      <td className="d-hide-sm">
        <When none="erp.map.notYet" at={row.suggested_at} />
      </td>
      <td>
        <When none="erp.map.notYet" at={row.confirmed_at} />
      </td>
      <td>
        {state.known ? (
          <span className="d-books-rowacts">
            {row.state === "suggested" ? (
              <Button size="sm" onClick={() => onAsk({ kind: "confirm", row })}>
                {t("erp.map.items.confirm.action")}
              </Button>
            ) : null}
            <Button size="sm" onClick={() => onAsk({ kind: "retire", row })}>
              {t("erp.map.items.retire.action")}
            </Button>
          </span>
        ) : null}
      </td>
    </tr>
  );
}

function ItemDialog({
  c,
  ask,
  names: productNames,
  writes,
  onClose,
}: Readonly<{
  c: BooksCopy;
  ask: ItemAsk;
  names: ProductNames;
  writes: Record<ItemAsk["kind"], LinkWrite<VersionedTarget>>;
  onClose: () => void;
}>) {
  const t = useT();
  const { row } = ask;
  const names = {
    product: <ProductRef id={row.tenant_product_id} names={productNames} nameOnly />,
    item: <Mono value={row.erpnext_item_ref} />,
  };
  const confirm = ask.kind === "confirm";
  return (
    <LinkDialog
      c={c}
      title={t(confirm ? "erp.map.items.confirm.label" : "erp.map.items.retire.label")}
      confirm={t(confirm ? "erp.map.items.confirm.action" : "erp.map.items.retire.action")}
      done={t(confirm ? "erp.map.items.notice.confirmed" : "erp.map.items.notice.retired")}
      destructive={!confirm}
      write={writes[ask.kind]}
      vars={{ id: row.id, version: row.version }}
      onClose={onClose}
    >
      <p>
        {t.rich(confirm ? "erp.map.items.confirm.prompt" : "erp.map.items.retire.prompt", names)}
      </p>
      <p>{c.wholeTenant}</p>
      <p>{confirm ? c.confirmUndo : c.retireUndo}</p>
    </LinkDialog>
  );
}

function Items({
  c,
  tenantId,
  params,
  set,
  panel,
}: Readonly<Pick<LinksProps, "c" | "tenantId" | "params" | "set"> & { panel: LinksPanel }>) {
  const t = useT();
  const state = parseStateFilter(params.get("state"));
  const list = useItemMappings(tenantId, state, true);
  const names = useProductNames(
    tenantId,
    [...new Set(list.rows.map((r) => r.tenant_product_id))],
    {},
  );
  const writes = {
    confirm: useLinkWrite("confirm", useConfirmItemMapping(tenantId)),
    retire: useLinkWrite("retireItem", useRetireItemMapping(tenantId)),
  };
  const suggest = useLinkWrite("suggest", useSuggestItemMapping(tenantId));
  const [ask, setAsk] = useState<ItemAsk | null>(null);
  const [draft, setDraft] = useState<ItemDraft>(EMPTY_ITEM);
  // A confirmed or retired row can leave the list (a filter, the active-only list): focus then
  // goes to the section heading instead of the page.
  useFocusHeadingWhenLost(ask !== null, ITEMS_H);
  return (
    <BooksPanel
      id={ITEMS_H}
      title={t("erp.map.items.title")}
      note={t("erp.map.items.note")}
      aside={
        tenantId ? (
          <Button
            id={ITEM_OPENER}
            size="sm"
            className="d-books-panelact"
            onClick={() => {
              if (isFinal(suggest.outcome)) suggest.reset();
              panel.open(LINK_ITEM);
            }}
          >
            {t("erp.map.items.suggestNew.action")}
          </Button>
        ) : null
      }
    >
      <FilterSelect
        className="d-books-sel"
        label={t("erp.map.items.filter")}
        value={state}
        onChange={(v) => set({ state: v || null })}
        options={[
          ["", t("erp.map.items.filter.all")],
          ["suggested", t("erp.map.items.filter.suggested")],
          ["confirmed", t("erp.map.items.filter.confirmed")],
        ]}
      />
      <QueueBody
        c={c}
        list={cursorOf(list)}
        caption={t("erp.map.items.title")}
        empty={
          <div className="d-empty">
            <h3>{state ? c.filteredEmpty : c.itemsEmpty}</h3>
            {state ? (
              <button
                type="button"
                className="d-btn d-btn--sm"
                onClick={() => set({ state: null })}
              >
                {c.clearFilters}
              </button>
            ) : null}
          </div>
        }
        head={[
          t("erp.map.items.col.product"),
          t("erp.map.items.col.item"),
          t("erp.map.items.col.state"),
          [t("erp.map.items.col.source"), "d-hide-sm"],
          [t("erp.map.items.col.suggestedAt"), "d-hide-sm"],
          t("erp.map.items.col.confirmedAt"),
          t("erp.map.col.actions"),
        ]}
        row={(row) => (
          <ItemRow
            key={row.id}
            row={row}
            names={names}
            onAsk={(next) => {
              writes[next.kind].reset();
              setAsk(next);
            }}
          />
        )}
      />
      {ask ? (
        <ItemDialog c={c} ask={ask} names={names} writes={writes} onClose={() => setAsk(null)} />
      ) : null}
      {tenantId && panel.panel === LINK_ITEM ? (
        <SuggestSheet
          c={c}
          tenantId={tenantId}
          write={suggest}
          draft={draft}
          setDraft={setDraft}
          onWrite={(busy) => panel.hold(LINK_ITEM, busy ? "busy" : "failed")}
          onSaved={() => setDraft(EMPTY_ITEM)}
          onClose={panel.close}
        />
      ) : null}
    </BooksPanel>
  );
}

export function Links({
  c,
  tenantId,
  stores,
  storesState = "ready",
  params,
  limited = false,
  set,
}: Readonly<LinksProps>): React.JSX.Element {
  const panel = usePanel({
    [LINK_ITEM]: { opener: ITEM_OPENER, fallback: ITEMS_H },
    [LINK_STORE]: { opener: STORE_OPENER, fallback: WH_H },
    [LINK_TRANSIT]: { opener: TRANSIT_OPENER, fallback: TRANSIT_H },
  });
  return (
    <div className="d-stack">
      <p className="d-muted d-books-lead">{c.tenantWide}</p>
      <Items c={c} tenantId={tenantId} params={params} set={set} panel={panel} />
      <Warehouses
        c={c}
        tenantId={tenantId}
        stores={stores}
        storesState={storesState}
        panel={panel}
      />
      <Transit c={c} tenantId={tenantId} panel={panel} limited={limited} />
    </div>
  );
}
