import { type MessageKey, useT } from "@/i18n";
import { PAYER_CATEGORIES, type PayerCategory } from "@/lib/payerCreateForm";
import { type PayerRow, payerCategoryKey, payerScope, payerStatusKey } from "@/lib/payerListLogic";
import { type PayerFilters, type PayerListError, usePayerAccounts } from "@/lib/usePayerAccounts";
import type { SaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { usePanel } from "../panel/usePanel";
import { Panel } from "../today/parts";
import type { ScopeStoreRow } from "../types";
import { Button, Pill } from "../ui";
import { PayerCreateSheet, type PayerWrite } from "./PayerCreateSheet";
import { FilterSelect } from "./Vouchers";
import { PAYER_NEW_PANEL } from "./payersLogic";
import { Mono, NoticeLine, PagedBody, ViewHead } from "./writeParts";
import "./writes.css";

/**
 * RT-1762 (W8) Sales > Payers in VNext, on the classic payer-account reads and create (017, RT-421):
 * the tenant's payer accounts newest first, keyset paged (a failed later page keeps the rows), a
 * category filter kept in the URL, and "Create payer" in the side sheet. Owner and tenant_admin
 * only (`canReadPayers`). Status is display-only: v1 has no edit or suspend.
 */

const OPENER = "d-payer-new";
const LIST_H = "d-payer-list-h";

const READ_KEYS: Record<PayerListError["kind"], MessageKey> = {
  session: "payers.list.sessionExpired",
  forbidden: "payers.list.forbidden",
  generic: "payers.list.loadFailed",
};

function Row({ row, stores }: Readonly<{ row: PayerRow; stores: readonly ScopeStoreRow[] }>) {
  const t = useT();
  const scope = payerScope(row, stores);
  return (
    <tr>
      <th scope="row" className="d-sw-wrap">
        <bdi dir="auto">{row.displayName}</bdi>
      </th>
      <td>{t(payerCategoryKey(row.category))}</td>
      <td className="d-sw-wrap">
        {scope.kind === "tenant" ? (
          t("payers.scope.tenant")
        ) : (
          <bdi dir="auto">{scope.name ?? t("payers.scope.store")}</bdi>
        )}
      </td>
      <td className="d-sw-wrap d-hide-sm">
        {row.externalRef ? (
          <Mono value={row.externalRef} />
        ) : (
          <span className="d-muted">{t("payers.list.erpCustomerUnlinked")}</span>
        )}
      </td>
      <td>
        <Pill kind={row.status === "suspended" ? "warn" : "ok"}>
          {t(payerStatusKey(row.status))}
        </Pill>
      </td>
    </tr>
  );
}

function ListBody({
  list,
  stores,
}: Readonly<{ list: ReturnType<typeof usePayerAccounts>; stores: readonly ScopeStoreRow[] }>) {
  const t = useT();
  return (
    <PagedBody
      list={list}
      error={
        list.error ? (
          <NoticeLine
            messageKey={READ_KEYS[list.error.kind]}
            requestId={list.error.requestId}
            retry={list.error.kind === "generic" ? list.refetch : undefined}
            retryLabel={t("catalog.picker.retry")}
          />
        ) : null
      }
      empty={t(list.hasMore ? "payers.list.emptyPage" : "payers.list.empty")}
      caption={t("payers.list.caption")}
      loadMore={t("payers.list.loadMore")}
      head={
        <>
          <th>{t("payers.list.col.payer")}</th>
          <th>{t("payers.list.col.category")}</th>
          <th>{t("payers.list.col.scope")}</th>
          <th className="d-hide-sm">{t("payers.list.col.erpCustomer")}</th>
          <th>{t("payers.list.col.status")}</th>
        </>
      }
    >
      {list.rows.map((row) => (
        <Row key={row.payerRef} row={row} stores={stores} />
      ))}
    </PagedBody>
  );
}

/** The category filter lives in the URL, so a shared link or Back keeps it. */
function useCategory(): [PayerFilters, (c: string) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get("category") ?? "";
  const filters = useMemo<PayerFilters>(
    () =>
      (PAYER_CATEGORIES as readonly string[]).includes(raw)
        ? { category: raw as PayerCategory }
        : {},
    [raw],
  );
  const set = (c: string) => {
    const p = new URLSearchParams(params);
    if (c) p.set("category", c);
    else p.delete("category");
    setParams(p, { replace: true });
  };
  return [filters, set];
}

export function Payers({ scope }: Readonly<{ scope: SaleScope }>): React.JSX.Element {
  const t = useT();
  const qc = useQueryClient();
  const { adapter } = useShell();
  const stores = adapter.useStores();
  const [filters, setCategory] = useCategory();
  const list = usePayerAccounts(scope.tenantId, filters);
  const shows = (v: string) => v === PAYER_NEW_PANEL;
  const focus = useMemo(() => ({ [PAYER_NEW_PANEL]: { opener: OPENER, fallback: LIST_H } }), []);
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  // Held by the page, not the sheet: a draft restored after Back retries with the same key.
  const write = useRef<PayerWrite>({ unanswered: false });
  const toast = useToast();
  return (
    <>
      <ViewHead title={t("payers.list.title")}>
        <Button id={OPENER} variant="primary" onClick={() => panel.open(PAYER_NEW_PANEL)}>
          {t("payers.list.create")}
        </Button>
      </ViewHead>
      <Panel
        id={LIST_H}
        title={t("payers.list.caption")}
        aside={
          <span className="d-sw-filters">
            <FilterSelect
              label={t("payers.filter.category")}
              value={filters.category ?? ""}
              options={[
                ["", t("payers.filter.categoryAny")],
                ...PAYER_CATEGORIES.map((k) => [k, t(payerCategoryKey(k))] as const),
              ]}
              onChange={setCategory}
            />
          </span>
        }
      >
        <ListBody list={list} stores={stores.rows} />
      </Panel>
      {panel.panel === PAYER_NEW_PANEL && scope.tenantId ? (
        <PayerCreateSheet
          write={write}
          draft={draft}
          panel={PAYER_NEW_PANEL}
          stores={stores}
          onClose={panel.close}
          onCreated={() => {
            panel.close();
            toast.note(t("payers.next.created"));
            void qc.invalidateQueries({ queryKey: ["payer-accounts", scope.tenantId] });
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}
