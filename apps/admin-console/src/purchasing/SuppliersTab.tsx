import { TableScrollRegion } from "@/components/DataTableScroll";
import { FormField } from "@/components/FormField";
import { FormSection } from "@/components/FormPage";
import { useT } from "@/i18n";
import {
  type Supplier,
  createSupplier,
  listSuppliers,
  updateSupplier,
} from "@/lib/purchasing-queries";
import {
  type Errors,
  type SupplierDraft,
  type SupplierField,
  buildSupplier,
  canManagePurchasing,
} from "@/lib/purchasingLogic";
/**
 * RT-1693 suppliers tab. Owner and tenant_admin add and edit; a store_manager reads (to pick a
 * supplier when receiving). An edit sends the version it read: a newer change is 409
 * `version_conflict`, and the drawer says to reopen the supplier.
 */
import { useState } from "react";
import { useOutletContext } from "react-router";
import type { PurchasingOutlet } from "./PurchasingLayout";
import { ActionsCol, Col, ListFrame, WriteDrawer } from "./PurchasingParts";
import { purchasingKeys, usePagedList, usePurchasingWrite } from "./usePurchasing";

const EMPTY: SupplierDraft = {
  name: "",
  taxRegistrationNumber: "",
  phone: "",
  defaultPaymentTermsDays: "",
  note: "",
};

function draftOf(s: Supplier): SupplierDraft {
  return {
    name: s.name,
    taxRegistrationNumber: s.taxRegistrationNumber ?? "",
    phone: s.phone ?? "",
    defaultPaymentTermsDays:
      s.defaultPaymentTermsDays === null || s.defaultPaymentTermsDays === undefined
        ? ""
        : String(s.defaultPaymentTermsDays),
    note: s.note ?? "",
  };
}

function SupplierDrawer({
  tenantId,
  supplier,
  onClose,
}: Readonly<{ tenantId: string; supplier: Supplier | null; onClose: () => void }>) {
  const t = useT();
  const [draft, setDraft] = useState<SupplierDraft>(supplier ? draftOf(supplier) : EMPTY);
  const [active, setActive] = useState(supplier?.active ?? true);
  const [errors, setErrors] = useState<Errors<SupplierField>>({});
  const write = usePurchasingWrite<Supplier>(tenantId, (body, key) =>
    supplier ? updateSupplier(supplier.supplierId, body, key) : createSupplier(body, key),
  );
  const set = (field: SupplierField) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setDraft((d) => ({ ...d, [field]: e.target.value }));
  const err = (field: SupplierField): string | undefined => {
    const e = errors[field];
    return e ? t(e) : undefined;
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const built = buildSupplier(draft);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    const body = supplier ? { ...built.body, active, version: supplier.version } : built.body;
    if (await write.submit(body)) onClose();
  }

  const field = (name: SupplierField, labelKey: Parameters<typeof t>[0], ltr = false) => (
    <FormField
      id={`supplier-${name}`}
      label={t(labelKey)}
      required={name === "name"}
      error={err(name)}
    >
      {(aria) => (
        <input
          id={`supplier-${name}`}
          className="input"
          autoComplete="off"
          dir={ltr ? "ltr" : undefined}
          value={draft[name]}
          onChange={set(name)}
          {...aria}
        />
      )}
    </FormField>
  );

  return (
    <WriteDrawer
      title={t(supplier ? "purchasing.suppliers.editTitle" : "purchasing.suppliers.addTitle")}
      write={write}
      submitLabel={t(supplier ? "purchasing.suppliers.save" : "purchasing.suppliers.add")}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <FormSection>
        {field("name", "purchasing.field.supplierName")}
        {field("taxRegistrationNumber", "purchasing.field.trn", true)}
        {field("phone", "purchasing.field.phone", true)}
        {field("defaultPaymentTermsDays", "purchasing.field.terms", true)}
        {field("note", "purchasing.field.note")}
      </FormSection>
      {supplier ? (
        <label className="purchasing__choice">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {t("purchasing.field.active")}
        </label>
      ) : null}
    </WriteDrawer>
  );
}

function SupplierRow({
  supplier: s,
  onEdit,
}: Readonly<{ supplier: Supplier; onEdit?: () => void }>): React.JSX.Element {
  const t = useT();
  const ltrOrDash = (v: string | null | undefined) => (v ? <bdi dir="ltr">{v}</bdi> : "—");
  return (
    <tr className="data-table__row">
      <th scope="row">
        <bdi>{s.name}</bdi>
      </th>
      <td>{ltrOrDash(s.taxRegistrationNumber)}</td>
      <td>{ltrOrDash(s.phone)}</td>
      <td className="data-table__cell--num">{s.defaultPaymentTermsDays ?? "—"}</td>
      <td>
        <span className={s.active ? "badge" : "badge badge--warning"}>
          {t(s.active ? "purchasing.suppliers.active" : "purchasing.suppliers.inactive")}
        </span>
      </td>
      {onEdit ? (
        <td>
          <button
            type="button"
            className="btn-secondary"
            aria-label={t("purchasing.suppliers.editOf", { name: s.name })}
            onClick={onEdit}
          >
            {t("purchasing.suppliers.edit")}
          </button>
        </td>
      ) : null}
    </tr>
  );
}

export function SuppliersTab(): React.JSX.Element {
  const t = useT();
  const scope = useOutletContext<PurchasingOutlet>();
  const manage = canManagePurchasing(scope.role);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);
  const list = usePagedList<Supplier>(
    purchasingKeys.list(scope.tenantId, "suppliers", includeInactive ? "all" : "active"),
    Boolean(scope.tenantId),
    (pageToken) => listSuppliers({ includeInactive, pageToken }),
  );

  return (
    <section aria-labelledby="purchasing-suppliers-title">
      <h2 id="purchasing-suppliers-title" className="sr-only">
        {t("purchasing.tab.suppliers")}
      </h2>
      <div className="purchasing__toolbar">
        <label className="purchasing__choice">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => setIncludeInactive(e.target.checked)}
          />
          {t("purchasing.suppliers.includeInactive")}
        </label>
        {manage ? (
          <button type="button" className="btn-primary" onClick={() => setEditing("new")}>
            {t("purchasing.suppliers.add")}
          </button>
        ) : null}
      </div>
      <ListFrame
        list={list}
        noun={t("purchasing.suppliers.noun")}
        emptyKey="purchasing.suppliers.empty"
      >
        {(rows) => (
          <TableScrollRegion>
            {(captionId) => (
              <table className="data-table">
                <caption id={captionId} className="data-table__caption">
                  {t("purchasing.tab.suppliers")}
                </caption>
                <thead>
                  <tr>
                    <Col k="purchasing.field.supplierName" />
                    <Col k="purchasing.field.trn" />
                    <Col k="purchasing.field.phone" />
                    <Col k="purchasing.field.terms" num />
                    <Col k="purchasing.col.status" />
                    {manage ? <ActionsCol /> : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <SupplierRow
                      key={s.supplierId}
                      supplier={s}
                      onEdit={manage ? () => setEditing(s) : undefined}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </TableScrollRegion>
        )}
      </ListFrame>
      {editing && scope.tenantId ? (
        <SupplierDrawer
          tenantId={scope.tenantId}
          supplier={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}
