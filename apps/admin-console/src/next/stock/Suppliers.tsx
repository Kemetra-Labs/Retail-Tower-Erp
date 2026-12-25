import { useT } from "@/i18n";
import {
  type Supplier,
  createSupplier,
  listSuppliers,
  updateSupplier,
} from "@/lib/purchasing-queries";
import { purchasingKeys, usePagedList, usePurchasingWrite } from "@/lib/usePurchasing";
import { useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { PANEL_PARAM } from "../panel/param";
import { type PanelFocus, isPushedPanel, usePanel } from "../panel/usePanel";
import { DocTable } from "../table";
import { Panel } from "../today/parts";
import { Button, Check, Pill } from "../ui";
import { ListFoot, ListState } from "./PurchasingParts";
import { CreateSupplierSheet, EditSupplierSheet } from "./SupplierSheet";
import type { StockCopy } from "./copy";
import {
  SUPPLIER_NEW_PANEL,
  cameFromReceipt,
  isSupplierPanel,
  supplierEditIdOf,
  supplierEditPanel,
} from "./purchasingPaths";

/**
 * RT-1760 (W6b) Stock > Purchasing > Suppliers: the tenant's suppliers (every store role reads them,
 * as in classic, to pick one when receiving), active only unless "Show inactive" is on. Owners and
 * tenant admins add one (`?panel=supplier-new`) and edit one (`?panel=supplier-edit:<id>`). Each
 * write's key is held per supplier outside the screen, so a resend after an unclear answer replays
 * it, also after Back.
 */

const HEADING = "d-suppliers-h";
const NEW_OPENER = "d-supplier-new";
const editOpener = (id: string) => `d-supplier-edit-${id}`;

/**
 * Focus after a sheet closes: its opener, else the list's heading. The open edit panel is listed
 * even when its supplier is not in the loaded rows (a linked inactive supplier).
 */
function useSupplierFocus(rows: readonly Supplier[], open: string | null): PanelFocus {
  return useMemo(() => {
    const map: PanelFocus = { [SUPPLIER_NEW_PANEL]: { opener: NEW_OPENER, fallback: HEADING } };
    const ids = rows.map((s) => s.supplierId);
    const linked = supplierEditIdOf(open);
    for (const id of linked ? [...ids, linked] : ids) {
      map[supplierEditPanel(id)] = { opener: editOpener(id), fallback: HEADING };
    }
    return map;
  }, [rows, open]);
}

const ltrOrDash = (v: string | null | undefined) =>
  v ? (
    <bdi className="d-num" dir="ltr">
      {v}
    </bdi>
  ) : (
    "—"
  );

function SupplierRows({
  rows,
  manage,
  onEdit,
}: Readonly<{ rows: readonly Supplier[]; manage: boolean; onEdit: (id: string) => void }>) {
  const t = useT();
  return (
    <>
      {rows.map((s) => (
        <tr key={s.supplierId} data-testid="supplier-row">
          <th scope="row">
            <bdi dir="auto">{s.name}</bdi>
          </th>
          <td className="d-hide-sm">{ltrOrDash(s.taxRegistrationNumber)}</td>
          <td className="d-hide-sm">{ltrOrDash(s.phone)}</td>
          <td className="r">
            <span className="d-num">{s.defaultPaymentTermsDays ?? "—"}</span>
          </td>
          <td>
            <Pill kind={s.active ? "ok" : "unknown"}>
              {t(s.active ? "purchasing.suppliers.active" : "purchasing.suppliers.inactive")}
            </Pill>
          </td>
          {manage ? (
            <td>
              <Button
                id={editOpener(s.supplierId)}
                size="sm"
                aria-label={t("purchasing.suppliers.editOf", { name: s.name })}
                onClick={() => onEdit(s.supplierId)}
              >
                {t("purchasing.suppliers.edit")}
              </Button>
            </td>
          ) : null}
        </tr>
      ))}
    </>
  );
}

/** The open sheet: add, or edit the supplier the panel names. */
function SupplierSheets({
  tenantId,
  panel,
  draft,
  note,
}: Readonly<{
  tenantId: string;
  panel: ReturnType<typeof usePanel>;
  draft: ReturnType<typeof usePanelDraft>;
  note: (text: string) => void;
}>) {
  const t = useT();
  const value = panel.panel ?? "";
  const supplierId = supplierEditIdOf(value) ?? "";
  const slot = supplierId ? `supplier:${supplierId}` : "supplier-new";
  const write = usePurchasingWrite<Supplier>(
    tenantId,
    (body, key) => (supplierId ? updateSupplier(supplierId, body, key) : createSupplier(body, key)),
    slot,
  );
  const location = useLocation();
  const done = (text: string) => () => {
    note(text);
    panel.close();
  };
  // RT-1814: a supplier added from an empty receipt's link goes back to that receipt's own entry
  // (the panel's own close: one step back, guarded). Only the link's entry does; a pasted URL or the
  // page's own add ends as any other add.
  const returns = !supplierId && cameFromReceipt(location.state) && isPushedPanel(location.state);
  const created = returns ? panel.close : done(t("purchasing.v.supplierCreated"));
  if (!supplierId) {
    return (
      <CreateSupplierSheet
        draft={draft}
        panel={value}
        write={write}
        onClose={panel.close}
        onDone={created}
      />
    );
  }
  return (
    <EditSupplierSheet
      key={value}
      tenantId={tenantId}
      supplierId={supplierId}
      draft={draft}
      panel={value}
      write={write}
      onClose={panel.close}
      onDone={done(t("purchasing.v.supplierSaved"))}
    />
  );
}

export function Suppliers({
  s,
  tenantId,
  manage,
}: Readonly<{ s: StockCopy; tenantId: string; manage: boolean }>): React.JSX.Element {
  const t = useT();
  const [includeInactive, setIncludeInactive] = useState(false);
  const list = usePagedList<Supplier>(
    purchasingKeys.list(tenantId, "suppliers", includeInactive ? "all" : "active"),
    true,
    (pageToken) => listSuppliers({ includeInactive, pageToken }),
  );
  // A linked form gets its own history entry only when it will show: by role and form kind.
  const shows = (v: string) => manage && isSupplierPanel(v);
  const [params] = useSearchParams();
  const panel = usePanel(useSupplierFocus(list.rows, params.get(PANEL_PARAM)), shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();
  const sheetOpen = shows(panel.panel ?? "");
  return (
    <>
      <p className="d-muted d-count-notes">{t("purchasing.v.suppliersIntro")}</p>
      <Panel
        id={HEADING}
        title={t("purchasing.tab.suppliers")}
        aside={
          manage ? (
            <Button
              id={NEW_OPENER}
              variant="primary"
              onClick={() => panel.open(SUPPLIER_NEW_PANEL)}
            >
              {t("purchasing.suppliers.add")}
            </Button>
          ) : null
        }
      >
        <div className="d-stock-pad">
          <Check
            label={t("purchasing.suppliers.includeInactive")}
            checked={includeInactive}
            onChange={(e) => setIncludeInactive(e.target.checked)}
          />
        </div>
        <ListState s={s} list={list} empty="purchasing.suppliers.empty" />
        {list.rows.length > 0 ? (
          <DocTable
            caption={t("purchasing.tab.suppliers")}
            head={
              <>
                <th>{t("purchasing.field.supplierName")}</th>
                <th className="d-hide-sm">{t("purchasing.field.trn")}</th>
                <th className="d-hide-sm">{t("purchasing.field.phone")}</th>
                <th className="r">{t("purchasing.field.terms")}</th>
                <th>{t("purchasing.col.status")}</th>
                {manage ? (
                  <th>
                    <span className="d-sr">{t("purchasing.col.actions")}</span>
                  </th>
                ) : null}
              </>
            }
          >
            <SupplierRows
              rows={list.rows}
              manage={manage}
              onEdit={(id) => panel.open(supplierEditPanel(id))}
            />
          </DocTable>
        ) : null}
        <ListFoot s={s} list={list} />
      </Panel>
      <SavedToast note={toast.toast} onDone={toast.clear} />
      {sheetOpen && (
        <SupplierSheets tenantId={tenantId} panel={panel} draft={draft} note={toast.note} />
      )}
    </>
  );
}
