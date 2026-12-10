import { type Locale, type MessageKey, useLocale, useT } from "@/i18n";
import {
  type VoucherFilters,
  type VoucherReadError,
  useVoucherList,
  voucherQueryKeys,
} from "@/lib/useVouchers";
import {
  VOUCHER_STATUSES,
  type VoucherRow,
  formatVoucherAmount,
  voucherEligibility,
  voucherStatusKey,
} from "@/lib/voucherLogic";
import type { SaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { usePanelDraft } from "../panel/draft";
import { usePanel } from "../panel/usePanel";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel } from "../today/format";
import { Panel } from "../today/parts";
import type { ScopeStoreRow } from "../types";
import { Button, Pill } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { LoadingPanel } from "../workspace";
import { type IssueHeld, VoucherIssueSheet } from "./VoucherIssueSheet";
import { VOUCHER_ISSUE_PANEL, statusParam, voucherPill, vouchersPath } from "./vouchersLogic";
import { Mono, NoticeLine, ViewHead } from "./writeParts";
import "./writes.css";

/**
 * RT-1761 (W7) Sales > Vouchers in VNext, on the classic voucher reads and writes (RT-1109): the
 * tenant's vouchers newest first, keyset paged (a failed later page keeps the rows), status and
 * store filters kept in the URL, each voucher's record page (with cancel), and "Issue vouchers" in
 * the side sheet. Owner and tenant_admin only (`canReadVouchers`); the server decides each store.
 * No read ever carries a code: codes show once, in the issue sheet.
 */

const OPENER = "d-voucher-issue";
const LIST_H = "d-voucher-list-h";

const READ_KEYS: Record<VoucherReadError["kind"], MessageKey> = {
  session: "vouchers.errors.session",
  forbidden: "vouchers.errors.forbidden",
  notFound: "vouchers.list.loadFailed",
  generic: "vouchers.list.loadFailed",
};

export function VoucherStatusPill({ status }: Readonly<{ status: string }>) {
  const t = useT();
  return <Pill kind={voucherPill(status)}>{t(voucherStatusKey(status))}</Pill>;
}

/** Where a voucher is valid: all stores, or the stores the roster names (and how many it does not). */
export function ValidIn({
  row,
  stores,
}: Readonly<{
  row: Pick<VoucherRow, "applies_to_all_stores" | "eligible_store_ids">;
  stores: readonly ScopeStoreRow[];
}>) {
  const t = useT();
  const locale = useLocale();
  const e = voucherEligibility(row, stores);
  if (e.kind === "all") return <>{t("vouchers.eligibility.all")}</>;
  const parts = [
    ...e.names,
    ...(e.unnamed > 0 ? [t("vouchers.eligibility.unnamed", { count: e.unnamed })] : []),
  ];
  return <bdi dir="auto">{new Intl.ListFormat(locale, { type: "unit" }).format(parts)}</bdi>;
}

function Row({
  row,
  stores,
  locale,
}: Readonly<{ row: VoucherRow; stores: readonly ScopeStoreRow[]; locale: Locale }>) {
  const t = useT();
  const amount = formatVoucherAmount(row.amount_minor, row.currency_code);
  return (
    <tr>
      <th scope="row">
        <Link
          className="d-sw-rowlink"
          to={vouchersPath(row.voucher_id)}
          aria-label={t("vouchers.list.openLabel", {
            amount,
            issued: dateTimeYearLabel(row.created_at, locale),
          })}
        >
          <Mono value={amount} />
        </Link>
      </th>
      <td>
        <VoucherStatusPill status={row.status} />
      </td>
      <td className="d-sw-wrap">
        <ValidIn row={row} stores={stores} />
      </td>
      <td className="d-num d-hide-sm">
        {row.expires_at ? dateTimeYearLabel(row.expires_at, locale) : t("vouchers.list.noExpiry")}
      </td>
      <td className="d-num">{dateTimeYearLabel(row.created_at, locale)}</td>
    </tr>
  );
}

/** One list filter: a label and a select of `[value, text]` pairs ("" is no filter). */
function FilterSelect({
  label,
  value,
  options,
  onChange,
}: Readonly<{
  label: string;
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  onChange: (value: string) => void;
}>) {
  return (
    <label className="d-input d-sw-filter">
      <span className="d-muted">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function Filters({
  stores,
  value,
  onChange,
}: Readonly<{
  stores: readonly ScopeStoreRow[];
  value: VoucherFilters;
  onChange: (next: VoucherFilters) => void;
}>) {
  const t = useT();
  return (
    <span className="d-sw-filters">
      <FilterSelect
        label={t("vouchers.filters.status")}
        value={value.status ?? ""}
        options={[
          ["", t("vouchers.filters.statusAny")],
          ...VOUCHER_STATUSES.map((s) => [s, t(voucherStatusKey(s))] as const),
        ]}
        onChange={(v) => onChange({ ...value, status: statusParam(v) })}
      />
      <FilterSelect
        label={t("vouchers.filters.store")}
        value={value.eligible_store_id ?? ""}
        options={[
          ["", t("vouchers.filters.storeAny")],
          ...stores.map((s) => [s.id, s.name ?? s.id] as const),
        ]}
        onChange={(v) => onChange({ ...value, eligible_store_id: v || undefined })}
      />
    </span>
  );
}

function ListBody({
  list,
  filtered,
  stores,
  locale,
  retry,
}: Readonly<{
  list: ReturnType<typeof useVoucherList>;
  filtered: boolean;
  stores: readonly ScopeStoreRow[];
  locale: Locale;
  retry: () => void;
}>) {
  const t = useT();
  if (list.isLoading) return <LoadingPanel label={t("common.loading")} height={160} />;
  const error = list.error ? (
    <NoticeLine
      messageKey={READ_KEYS[list.error.kind]}
      requestId={list.error.requestId}
      retry={list.error.kind === "generic" ? retry : undefined}
      retryLabel={t("catalog.picker.retry")}
    />
  ) : null;
  if (list.rows.length === 0) {
    if (list.error) return <div className="d-sw-pad">{error}</div>;
    let empty: MessageKey = "vouchers.list.empty";
    if (list.hasMore) empty = "vouchers.list.emptyPage";
    else if (filtered) empty = "vouchers.list.emptyFiltered";
    return (
      <>
        <p className="d-muted d-sw-pad">{t(empty)}</p>
        {list.hasMore ? <More list={list} /> : null}
      </>
    );
  }
  return (
    <>
      <ScrollRegion caption={t("vouchers.list.caption")}>
        <table className="d-table">
          <caption className="d-sr">{t("vouchers.list.caption")}</caption>
          <thead>
            <tr>
              <th>{t("vouchers.list.col.value")}</th>
              <th>{t("vouchers.list.col.status")}</th>
              <th>{t("vouchers.list.col.validIn")}</th>
              <th className="d-hide-sm">{t("vouchers.list.col.expires")}</th>
              <th>{t("vouchers.list.col.issued")}</th>
            </tr>
          </thead>
          <tbody>
            {list.rows.map((row) => (
              <Row key={row.voucher_id} row={row} stores={stores} locale={locale} />
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      {error ? <div className="d-sw-pad">{error}</div> : null}
      {list.hasMore ? <More list={list} /> : null}
    </>
  );
}

function More({ list }: Readonly<{ list: ReturnType<typeof useVoucherList> }>) {
  const t = useT();
  return (
    <div className="d-sw-pad">
      <Button onClick={list.loadMore} disabled={list.isFetchingNextPage}>
        {list.isFetchingNextPage ? t("common.loading") : t("vouchers.list.loadMore")}
      </Button>
    </div>
  );
}

/** The filters live in the URL, so a shared link or Back keeps them. */
function useFilters(): [VoucherFilters, (next: VoucherFilters) => void] {
  const [params, setParams] = useSearchParams();
  const status = statusParam(params.get("status"));
  const store = params.get("store") || undefined;
  const filters = useMemo(() => {
    const f: VoucherFilters = {};
    if (status) f.status = status;
    if (store) f.eligible_store_id = store;
    return f;
  }, [status, store]);
  const set = (next: VoucherFilters) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of [
      ["status", next.status],
      ["store", next.eligible_store_id],
    ] as const) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  };
  return [filters, set];
}

export function Vouchers({
  scope,
  locale,
}: Readonly<{ scope: SaleScope; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const qc = useQueryClient();
  const { adapter } = useShell();
  const stores = adapter.useStores();
  // A store-limited member cannot issue for all stores (classic VoucherList, the server's 403).
  const tenantWide = useStoreAccess() !== "specific";
  const [filters, setFilters] = useFilters();
  const list = useVoucherList(scope.tenantId, filters);
  const shows = (v: string) => v === VOUCHER_ISSUE_PANEL;
  const focus = useMemo(
    () => ({ [VOUCHER_ISSUE_PANEL]: { opener: OPENER, fallback: LIST_H } }),
    [],
  );
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  // The codes (or the unconfirmed attempt) live here only while the sheet is open.
  const [held, setHeld] = useState<IssueHeld | null>(null);
  const refresh = () =>
    void qc.invalidateQueries({ queryKey: voucherQueryKeys.all(scope.tenantId) });
  const open = panel.panel === VOUCHER_ISSUE_PANEL;
  const heldNow = useRef(held);
  heldNow.current = held;
  const refreshNow = useRef(refresh);
  refreshNow.current = refresh;
  useEffect(() => {
    if (open) return;
    // Back with codes showing comes straight back to ask (the draft says so): keep them for that.
    const returning = draft.current?.panel === VOUCHER_ISSUE_PANEL && draft.current.ask;
    if (returning) return;
    // Back past an unconfirmed attempt: the list must show what the server may have made.
    if (heldNow.current?.kind === "uncertain") refreshNow.current();
    setHeld(null);
  }, [open, draft]);
  return (
    <>
      <ViewHead title={t("vouchers.list.title")}>
        <Button
          id={OPENER}
          variant="primary"
          onClick={() => {
            // A fresh issue never shows codes a lost Back step left behind.
            setHeld(null);
            panel.open(VOUCHER_ISSUE_PANEL);
          }}
        >
          {t("vouchers.list.issue")}
        </Button>
      </ViewHead>
      <Panel
        id={LIST_H}
        title={t("vouchers.list.caption")}
        aside={<Filters stores={stores.rows} value={filters} onChange={setFilters} />}
      >
        <ListBody
          list={list}
          filtered={Boolean(filters.status || filters.eligible_store_id)}
          stores={stores.rows}
          locale={locale}
          retry={refresh}
        />
      </Panel>
      {open && scope.tenantId ? (
        <VoucherIssueSheet
          held={held}
          onHeld={setHeld}
          draft={draft}
          panel={VOUCHER_ISSUE_PANEL}
          tenantWide={tenantWide}
          stores={stores}
          onClose={() => {
            panel.close();
            refresh();
          }}
        />
      ) : null}
    </>
  );
}
