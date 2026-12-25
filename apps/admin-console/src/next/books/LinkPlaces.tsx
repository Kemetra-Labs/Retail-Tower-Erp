import { useT } from "@/i18n";
import type {
  ErpnextTransitWarehouseMapping,
  ErpnextWarehouseMapping,
} from "@/lib/erp-mapping-queries";
import { purposeKey, unmappedStores } from "@/lib/erpMappingLogic";
import {
  type TransitView,
  useRetireTransitWarehouseMapping,
  useRetireWarehouseMapping,
  useSetTransitWarehouseMapping,
  useSetWarehouseMapping,
  useTransitWarehouseMapping,
  useWarehouseMappings,
} from "@/lib/useErpMappings";
import { useState } from "react";
import type { ScopeStoreRow } from "../types";
import { Button } from "../ui";
import { EMPTY_STORE, LINK_STORE, LINK_TRANSIT, StoreSheet, TransitSheet } from "./LinkSheets";
import {
  LinkDialog,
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
import { BooksPanel, FailureBlock, Loading, Mono, StoreName, When } from "./parts";

/**
 * RT-1789 (Books W2) the Links view's store warehouses and transit warehouse, with their classic
 * writes (RT-725, RT-1648). A store gets a warehouse only while it has no active stock warehouse
 * (`unmappedStores`, over the caller's own stores), so a re-point is retire, then link again. The
 * transit warehouse is one per tenant and belongs to no store; shipment transfers need it.
 */

function WarehouseRow({
  c,
  row,
  stores,
  onRetire,
}: Readonly<{
  c: BooksCopy;
  row: ErpnextWarehouseMapping;
  stores: readonly ScopeStoreRow[];
  onRetire: (row: ErpnextWarehouseMapping) => void;
}>) {
  const t = useT();
  const purpose = purposeKey(row.purpose);
  return (
    <tr>
      <td className="em">
        <StoreName c={c} stores={stores} id={row.store_id} />
      </td>
      <td>{purpose ? t(purpose) : <Mono value={row.purpose} />}</td>
      <td>
        <Mono value={row.erpnext_warehouse_ref} />
      </td>
      <td className="d-hide-sm">
        <When none="erp.map.notYet" at={row.set_at} />
      </td>
      <td>
        <Button size="sm" onClick={() => onRetire(row)}>
          {t("erp.map.wh.retire.action")}
        </Button>
      </td>
    </tr>
  );
}

/** Why no warehouse can be linked now, if that is so (the list or the stores were not read). */
function linkBlocked(
  t: ReturnType<typeof useT>,
  listRead: boolean,
  storesState: "loading" | "ready" | "error",
  available: number,
): string | null {
  if (!listRead) return null;
  if (storesState === "error") return t("erp.map.wh.set.storesFailed");
  if (storesState === "ready" && available === 0) return t("erp.map.wh.set.allMapped");
  return null;
}

export function Warehouses({
  c,
  tenantId,
  stores,
  storesState,
  panel,
}: Readonly<{
  c: BooksCopy;
  tenantId: string | null;
  stores: readonly ScopeStoreRow[];
  storesState: "loading" | "ready" | "error";
  panel: LinksPanel;
}>): React.JSX.Element {
  const t = useT();
  const list = useWarehouseMappings(tenantId, true);
  const setWrite = useLinkWrite("setWarehouse", useSetWarehouseMapping(tenantId));
  const retire = useLinkWrite("retireWarehouse", useRetireWarehouseMapping(tenantId));
  const [asking, setAsking] = useState<ErpnextWarehouseMapping | null>(null);
  const [draft, setDraft] = useState(EMPTY_STORE);
  useFocusHeadingWhenLost(asking !== null, WH_H);
  // The free stores are known only once the links were read (a failed read offers no link).
  const listRead = !list.isLoading && list.failure === undefined;
  const available = listRead ? unmappedStores(stores, list.rows) : [];
  const canLink = listRead && storesState === "ready" && available.length > 0;
  const blocked = linkBlocked(t, listRead, storesState, available.length);
  const sheet =
    panel.panel === LINK_STORE && (canLink || setWrite.pending || isFinal(setWrite.outcome));
  return (
    <BooksPanel
      id={WH_H}
      title={t("erp.map.wh.title")}
      note={t("erp.map.wh.note")}
      aside={
        canLink ? (
          <Button
            id={STORE_OPENER}
            size="sm"
            className="d-books-panelact"
            onClick={() => {
              if (isFinal(setWrite.outcome)) setWrite.reset();
              panel.open(LINK_STORE);
            }}
          >
            {c.linkStore}
          </Button>
        ) : null
      }
    >
      {blocked ? <p className="d-muted">{blocked}</p> : null}
      <QueueBody
        c={c}
        list={cursorOf(list)}
        caption={t("erp.map.wh.title")}
        empty={<p className="d-muted">{t("erp.map.wh.empty")}</p>}
        head={[
          t("erp.map.wh.col.store"),
          t("erp.map.wh.col.purpose"),
          t("erp.map.wh.col.warehouse"),
          [t("erp.map.wh.col.setAt"), "d-hide-sm"],
          t("erp.map.col.actions"),
        ]}
        row={(row) => (
          <WarehouseRow
            key={row.id}
            c={c}
            row={row}
            stores={stores}
            onRetire={(next) => {
              retire.reset();
              setAsking(next);
            }}
          />
        )}
      />
      {asking ? (
        <LinkDialog
          c={c}
          title={t("erp.map.wh.retire.label")}
          confirm={t("erp.map.wh.retire.action")}
          done={t("erp.map.wh.notice.retired")}
          destructive
          write={retire}
          vars={{ id: asking.id, version: asking.version }}
          onClose={() => setAsking(null)}
        >
          <p>
            {t.rich("erp.map.wh.retire.prompt", {
              store: <StoreName c={c} stores={stores} id={asking.store_id} />,
              warehouse: <Mono value={asking.erpnext_warehouse_ref} />,
            })}
          </p>
          <p>{c.oneStore}</p>
          <p>{c.retireUndo}</p>
        </LinkDialog>
      ) : null}
      {sheet ? (
        <StoreSheet
          c={c}
          stores={available}
          write={setWrite}
          draft={draft}
          setDraft={setDraft}
          // Settled as "failed" for every answer: if Back took the Sheet off meanwhile, its entry
          // is pushed again so the answer (a success too) shows in the Sheet (as W1's write-off).
          onWrite={(busy) => panel.hold(LINK_STORE, busy ? "busy" : "failed")}
          onSaved={() => setDraft(EMPTY_STORE)}
          onClose={panel.close}
        />
      ) : null}
    </BooksPanel>
  );
}

function ActiveTransit({
  mapping,
  onRetire,
}: Readonly<{ mapping: ErpnextTransitWarehouseMapping; onRetire: (() => void) | null }>) {
  const t = useT();
  return (
    <>
      <dl className="d-kv">
        <dt>{t("erp.map.wh.col.warehouse")}</dt>
        <dd>
          <Mono value={mapping.erpnext_warehouse_ref} />
        </dd>
        <dt>{t("erp.map.wh.col.setAt")}</dt>
        <dd>
          <When none="erp.map.notYet" at={mapping.set_at} />
        </dd>
      </dl>
      {onRetire ? (
        <div className="d-books-actrow">
          <Button size="sm" onClick={onRetire}>
            {t("erp.map.wh.retire.action")}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function TransitBody({
  c,
  view,
  onRetire,
}: Readonly<{ c: BooksCopy; view: TransitView; onRetire: (() => void) | null }>) {
  if (view.isLoading) return <Loading c={c} />;
  if (view.failure) return <FailureBlock c={c} failure={view.failure} retry={view.retry} />;
  if (view.mapping === undefined) return null;
  return (
    <>
      {view.mapping ? (
        <ActiveTransit mapping={view.mapping} onRetire={onRetire} />
      ) : (
        <p className="d-muted">{c.transitNone}</p>
      )}
      {/* A failed re-read keeps the earlier answer on screen and says so. */}
      {view.staleFailure ? (
        <FailureBlock c={c} failure={view.staleFailure} retry={view.retry} />
      ) : null}
    </>
  );
}

export function Transit({
  c,
  tenantId,
  panel,
  limited = false,
}: Readonly<{
  c: BooksCopy;
  tenantId: string | null;
  panel: LinksPanel;
  /** RTV-120: a store-limited member reads this company-wide record only. */
  limited?: boolean;
}>): React.JSX.Element {
  const t = useT();
  const view = useTransitWarehouseMapping(tenantId);
  const setWrite = useLinkWrite("setTransit", useSetTransitWarehouseMapping(tenantId));
  const retire = useLinkWrite("retireTransit", useRetireTransitWarehouseMapping(tenantId));
  const [asking, setAsking] = useState<ErpnextTransitWarehouseMapping | null>(null);
  const [draft, setDraft] = useState("");
  useFocusHeadingWhenLost(asking !== null, TRANSIT_H);
  const canSet = !limited && view.mapping === null;
  const sheet =
    panel.panel === LINK_TRANSIT && (canSet || setWrite.pending || isFinal(setWrite.outcome));
  return (
    <BooksPanel
      id={TRANSIT_H}
      title={t("erp.map.transit.title")}
      note={t("erp.map.transit.note")}
      aside={
        canSet ? (
          <Button
            id={TRANSIT_OPENER}
            size="sm"
            className="d-books-panelact"
            onClick={() => {
              if (isFinal(setWrite.outcome)) setWrite.reset();
              panel.open(LINK_TRANSIT);
            }}
          >
            {t("erp.map.transit.set.action")}
          </Button>
        ) : null
      }
    >
      <TransitBody
        c={c}
        view={view}
        onRetire={
          limited
            ? null
            : () => {
                retire.reset();
                setAsking(view.mapping ?? null);
              }
        }
      />
      {limited ? <p className="d-muted">{t("settings.needsAllStores")}</p> : null}
      {asking ? (
        <LinkDialog
          c={c}
          title={t("erp.map.transit.retire.label")}
          confirm={t("erp.map.wh.retire.action")}
          done={t("erp.map.transit.notice.retired")}
          destructive
          write={retire}
          vars={{ id: asking.id, version: asking.version }}
          onClose={() => setAsking(null)}
        >
          <p>
            {t.rich("erp.map.transit.retire.prompt", {
              warehouse: <Mono value={asking.erpnext_warehouse_ref} />,
            })}
          </p>
          <p>{c.wholeTenant}</p>
          <p>{c.retireUndo}</p>
        </LinkDialog>
      ) : null}
      {sheet ? (
        <TransitSheet
          c={c}
          write={setWrite}
          draft={draft}
          setDraft={setDraft}
          onWrite={(busy) => panel.hold(LINK_TRANSIT, busy ? "busy" : "failed")}
          onSaved={() => setDraft("")}
          onClose={panel.close}
        />
      ) : null}
    </BooksPanel>
  );
}
