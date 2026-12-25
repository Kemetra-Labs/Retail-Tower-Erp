import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import {
  type CreatePurchaseOrderRequest,
  type PurchaseOrder,
  createPurchaseOrder,
} from "@/lib/purchase-order-queries";
import { buildOrder } from "@/lib/purchaseOrderLogic";
import type { Supplier } from "@/lib/purchasing-queries";
import {
  type GoodsLineDraft,
  type LineErrors,
  expectedTotal,
  todayDate,
} from "@/lib/purchasingLogic";
import { trimQuantity } from "@/lib/quantity";
import { usePurchasingWrite } from "@/lib/usePurchasing";
import { useState } from "react";
import { useLocation } from "react-router";
import { DateEcho } from "../DateEcho";
import { useShell } from "../frame/context";
import type { DraftRef } from "../panel/draft";
import type { usePanel } from "../panel/usePanel";
import { Note } from "../ui";
import { CreateSheetFrame, TextField, WriteBanner, useCreateForm } from "./PurchasingForm";
import { AddProduct, LineList, SupplierSelect, type SuppliersRead, newLine } from "./ReceiptSheet";
import { useCountsCopy } from "./countsCopy";
import { ORDER_NEW_PANEL } from "./purchasingPaths";
import { ErrorLine } from "./transferParts";
import { type TransferProposal, proposalFrom } from "./transferProposal";

/**
 * RTV-59 "New order" (`?panel=order-new`): a supplier, the order date, an optional expected date and
 * 1 to 200 products, each with its quantity, unit and expected cost excluding VAT. There is no draft
 * state, edit or note. Confirmed before it is sent; the key is held per store, as for a receipt.
 */

interface Draft {
  supplierId: string;
  orderDate: string;
  expectedDate: string;
  lines: GoodsLineDraft[];
  nextId: number;
}

const blank = (): Draft => ({
  supplierId: "",
  orderDate: todayDate(),
  expectedDate: "",
  lines: [],
  nextId: 1,
});

/** RTV-86: a Reorder row's product and quantity as the first line; the rest is the person's. */
function startOf(proposal: TransferProposal | null): Draft {
  if (!proposal) return blank();
  const { productId, productName, quantity, unit } = proposal;
  const line = {
    key: "line-1",
    productId,
    productName,
    quantity: trimQuantity(quantity),
    unit,
    unitCost: "",
  };
  return { ...blank(), lines: [line], nextId: 2 };
}

const isDirty = (v: Draft): boolean =>
  Boolean(v.supplierId || v.expectedDate || v.lines.length > 0 || v.orderDate !== todayDate());

const notTracked = (p: CatalogProduct): MessageKey | undefined =>
  p.trackingMode && p.trackingMode !== "none" ? "purchaseOrders.errors.tracked" : undefined;

function supplierHint(read: SuppliersRead, count: number): MessageKey | undefined {
  if (read === "failed") return "purchasing.v.suppliersFailed";
  return read === "all" && count === 0 ? "purchaseOrders.noSuppliers" : undefined;
}

export function OrderSheet({
  tenantId,
  storeId,
  storeName,
  suppliers,
  suppliersRead,
  panel,
  draft,
  note,
}: Readonly<{
  tenantId: string;
  storeId: string;
  storeName: string;
  suppliers: readonly Supplier[];
  suppliersRead: SuppliersRead;
  panel: ReturnType<typeof usePanel>;
  draft: DraftRef;
  note: (text: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const userId = useShell().adapter.userId ?? "";
  const write = usePurchasingWrite<PurchaseOrder>(
    tenantId,
    (body, key) => createPurchaseOrder(storeId, body, key),
    // Per person: an unclear order is never shown to whoever signs in next on this tab.
    `order:${userId}:${storeId}`,
  );
  const [lineErrors, setLineErrors] = useState<Record<string, LineErrors>>({});
  const carried = proposalFrom(useLocation().state);
  // Another store's proposal never fills this store's order.
  const proposal = carried?.storeId === storeId ? carried : null;
  const f = useCreateForm<Draft, CreatePurchaseOrderRequest>({
    write,
    draft,
    panel: ORDER_NEW_PANEL,
    blank: () => startOf(proposal),
    dirtyOf: isDirty,
    onDone: () => {
      note(t("purchaseOrders.added"));
      panel.close();
    },
  });
  const { values, edit, errors } = f;
  const busy = write.pending;
  const active = suppliers.filter((s) => s.active);
  const hint = supplierHint(suppliersRead, active.length);

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (busy) return;
    const built = buildOrder(values);
    setLineErrors(built.lineErrors);
    f.check(built);
  }

  return (
    <CreateSheetFrame
      f={f}
      write={write}
      title={t("purchaseOrders.addTitle")}
      storeName={storeName}
      submitLabel={t("purchaseOrders.submit")}
      onClose={panel.close}
      confirm={(body) => ({
        title: t("purchaseOrders.confirm.title"),
        supplier: active.find((s) => s.supplierId === body.supplierId)?.name ?? "",
        count: body.lines.length,
        total: expectedTotal(values.lines),
        effect: t("purchaseOrders.confirm.effect"),
        confirmLabel: t("purchaseOrders.confirm.record"),
      })}
    >
      {proposal ? (
        <Note kind="info" title={t("purchaseOrders.proposal.title")}>
          <p>{t("purchaseOrders.proposal.check")}</p>
        </Note>
      ) : null}
      <p className="d-muted">{t("purchaseOrders.plain.notSent")}</p>
      <p className="d-muted">{t("purchaseOrders.plain.noEffect")}</p>
      <div className="d-prod-editfields">
        <SupplierSelect f={f} active={active} hint={hint} disabled={busy} />
      </div>
      <section className="d-transfer-lines" aria-labelledby={`${f.formId}-lines`}>
        <h3 id={`${f.formId}-lines`}>{t("purchasing.lines.title")}</h3>
        <LineList
          testId="order-line"
          costKey="purchaseOrders.field.expectedCost"
          lines={values.lines}
          errors={lineErrors}
          disabled={busy}
          onLines={(next) => edit((v) => ({ ...v, lines: next(v.lines) }))}
        />
        <ErrorLine text={errors.lines} />
        <AddProduct
          tenantId={tenantId}
          lines={values.lines}
          disabled={busy}
          refuse={notTracked}
          alreadyKey="purchaseOrders.errors.alreadyAdded"
          tooManyKey="purchaseOrders.errors.tooManyLines"
          onAdd={(p) =>
            edit((v) => ({ ...v, lines: [...v.lines, newLine(v.nextId, p)], nextId: v.nextId + 1 }))
          }
        />
      </section>
      <form id={f.formId} onSubmit={onSubmit} noValidate className="d-prod-editfields">
        <TextField
          label={t("purchaseOrders.field.orderDate")}
          error={errors.orderDate}
          required
          type="date"
          value={values.orderDate}
          disabled={busy}
          onChange={(orderDate) => edit((v) => ({ ...v, orderDate }))}
        />
        <DateEcho value={values.orderDate} />
        <TextField
          label={t("purchaseOrders.field.expectedDate")}
          optionalLabel={c.optional}
          error={errors.expectedDate}
          type="date"
          value={values.expectedDate}
          disabled={busy}
          onChange={(expectedDate) => edit((v) => ({ ...v, expectedDate }))}
        />
        <DateEcho value={values.expectedDate} />
        <WriteBanner write={write} />
      </form>
    </CreateSheetFrame>
  );
}
