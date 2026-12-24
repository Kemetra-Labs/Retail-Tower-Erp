import { useT } from "@/i18n";
import { type SupplierPayment, listSupplierPayments } from "@/lib/purchasing-queries";
/**
 * RT-1693 supplier payments (owner and tenant_admin). A payment settles one or more of a supplier's
 * invoices, in full or in part; the amount paid is the sum of the allocations less the supplier
 * credit used (RTV-42), so they can never disagree. `cash` pays from a store's cash; `bank_transfer` from the company's bank account in
 * ERPNext. Outstanding amounts are the server's; an allocation above one is refused (422
 * `over_allocated`).
 */
import { useState } from "react";
import { useOutletContext } from "react-router";
import { DocumentSection } from "./DocumentSection";
import { PaymentDrawer } from "./PaymentDrawer";
import type { PurchasingOutlet } from "./PurchasingLayout";
import { Col, DateSupplierCells, Money, PostingBadge } from "./PurchasingParts";
import { METHOD_KEY } from "./paymentMethod";
import { purchasingKeys, usePagedList } from "./usePurchasing";

export function PaymentsTab(): React.JSX.Element {
  const t = useT();
  const scope = useOutletContext<PurchasingOutlet>();
  const [adding, setAdding] = useState(false);
  const list = usePagedList<SupplierPayment>(
    purchasingKeys.list(scope.tenantId, "payments"),
    Boolean(scope.tenantId),
    (pageToken) => listSupplierPayments({ pageToken }),
  );

  return (
    <DocumentSection
      tab="payments"
      list={list}
      noun="purchasing.payments.noun"
      emptyKey="purchasing.payments.empty"
      add={{ label: "purchasing.payments.add", onClick: () => setAdding(true) }}
      columns={
        <>
          <Col k="purchasing.field.paymentDate" />
          <Col k="purchasing.field.supplier" />
          <Col k="purchasing.field.method" />
          <Col k="purchasing.payments.amount" num />
          <Col k="purchasing.payments.invoiceCount" />
          <Col k="purchasing.col.posting" />
        </>
      }
      row={(p) => (
        <tr key={p.paymentId} className="data-table__row">
          <DateSupplierCells date={p.businessDate} supplier={p.supplierName} />
          <td>{t(METHOD_KEY[p.method])}</td>
          <td className="data-table__cell--num">
            <Money amount={p.amount} currency={p.currencyCode} />
          </td>
          <td>{t("purchasing.payments.invoices", { count: p.allocations.length })}</td>
          <td>
            <PostingBadge status={p.posting.status} />
          </td>
        </tr>
      )}
    >
      {adding ? <PaymentDrawer scope={scope} onClose={() => setAdding(false)} /> : null}
    </DocumentSection>
  );
}
