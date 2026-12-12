import { type Locale, type MessageKey, useT } from "@/i18n";
import type { OfferSchedule, OfferState, OfferStoreScope, OfferSummary } from "@/lib/offer-queries";
import {
  OFFER_STATES,
  offerAccess,
  offerStateKey,
  scheduleText,
  scopeNames,
} from "@/lib/offerLogic";
import { type OfferListValue, type OfferReadError, useOfferList } from "@/lib/useOffers";
import type { SaleScope } from "@/sales-core/useSales";
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { Panel } from "../today/parts";
import type { ScopeStoreRow } from "../types";
import { Pill } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { classicOfferPath, offerName, offerPill, offersPath, stateParam } from "./offersLogic";
import { FilterSelect, NameList, PagedBody, ViewHead } from "./writeParts";
import "./writes.css";

/**
 * RT-1763 (W9) Sales > Offers in VNext, on the classic offer reads (RT-1338): the tenant's offers
 * newest first, keyset paged (a failed later page keeps the rows), a state filter kept in the URL,
 * and each offer's record page with its lifecycle (pause, resume, end, archive). Creating and
 * editing stay in the classic editor (D2): "New offer" and "Edit" open it. A store_manager's list
 * is filtered by the server to offers that cover their stores; the page says so.
 */

const LIST_H = "d-offer-list-h";

const READ_KEYS: Record<OfferReadError["kind"], MessageKey> = {
  session: "offers.error.session",
  forbidden: "offers.error.forbidden",
  notFound: "offers.list.loadFailed",
  generic: "offers.list.loadFailed",
};

export function OfferStatePill({ state }: Readonly<{ state: string }>) {
  const t = useT();
  return <Pill kind={offerPill(state)}>{t(offerStateKey(state))}</Pill>;
}

/** Store-local times are shown as written, never converted (classic `ScheduleText`). */
export function Schedule({ schedule }: Readonly<{ schedule: OfferSchedule }>) {
  const t = useT();
  const s = scheduleText(schedule);
  return (
    <span className="d-tnum">
      <bdi dir="ltr">{s.start}</bdi>
      {" – "}
      {s.end ? <bdi dir="ltr">{s.end}</bdi> : t("offers.schedule.open")}
      {/* RT-1805: the note and its brackets wrap as one piece, never a lone bracket. */}
      {s.storeLocal ? (
        <>
          {" "}
          <span className="d-keep">({t("offers.schedule.storeLocal")})</span>
        </>
      ) : null}
    </span>
  );
}

/** All stores, or the stores the roster names (and how many it does not). */
export function OfferStores({
  scope,
  stores,
  locale,
}: Readonly<{ scope: OfferStoreScope; stores: readonly ScopeStoreRow[]; locale: Locale }>) {
  const t = useT();
  const named = scopeNames(scope, stores);
  if (named.all) return <>{t("offers.scope.all")}</>;
  const rest = named.unnamed > 0 ? t("offers.scope.unnamed", { count: named.unnamed }) : undefined;
  return <NameList names={named.names} rest={rest} locale={locale} />;
}

function Row({
  row,
  stores,
  locale,
}: Readonly<{ row: OfferSummary; stores: readonly ScopeStoreRow[]; locale: Locale }>) {
  const t = useT();
  const name = offerName(row, locale);
  return (
    <tr>
      <th scope="row" className="d-sw-wrap">
        <Link
          className="d-sw-rowlink"
          to={offersPath(row.offerId)}
          aria-label={t("offers.list.openLabel", { name })}
        >
          <bdi dir="auto">{name}</bdi>
        </Link>
        {row.hasDraft ? <span className="d-muted"> · {t("offers.list.hasDraft")}</span> : null}
      </th>
      <td>
        <OfferStatePill state={row.state} />
      </td>
      <td className="d-sw-wrap d-hide-sm">
        <Schedule schedule={row.schedule} />
      </td>
      <td className="d-sw-wrap">
        <OfferStores scope={row.storeScope} stores={stores} locale={locale} />
      </td>
    </tr>
  );
}

function ListBody({
  list,
  filtered,
  stores,
  locale,
}: Readonly<{
  list: OfferListValue;
  filtered: boolean;
  stores: readonly ScopeStoreRow[];
  locale: Locale;
}>) {
  const t = useT();
  return (
    <PagedBody
      list={list}
      failure={
        list.error && { messageKey: READ_KEYS[list.error.kind], requestId: list.error.requestId }
      }
      empty={t(filtered ? "offers.list.emptyFiltered" : "offers.list.empty")}
      caption={t("offers.list.caption")}
      loadMore={t("offers.list.loadMore")}
      head={
        <>
          <th>{t("offers.list.col.name")}</th>
          <th>{t("offers.list.col.state")}</th>
          <th className="d-hide-sm">{t("offers.list.col.schedule")}</th>
          <th>{t("offers.list.col.stores")}</th>
        </>
      }
    >
      {list.rows.map((row) => (
        <Row key={row.offerId} row={row} stores={stores} locale={locale} />
      ))}
    </PagedBody>
  );
}

/** The state filter lives in the URL, so a shared link or Back keeps it. */
function useStateFilter(): [OfferState | undefined, (s: string) => void] {
  const [params, setParams] = useSearchParams();
  const state = stateParam(params.get("state"));
  const set = (s: string) => {
    const p = new URLSearchParams(params);
    if (stateParam(s)) p.set("state", s);
    else p.delete("state");
    setParams(p, { replace: true });
  };
  return [state, set];
}

/** Whether the server filters this caller's offer reads to their own stores (classic). */
export function useOwnStoresOnly(role: string | null | undefined): boolean {
  return useStoreAccess() === "specific" || role === "store_manager";
}

export function Offers({
  scope,
  locale,
}: Readonly<{ scope: SaleScope; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const { adapter } = useShell();
  const stores = adapter.useStores();
  const storeAccess = useStoreAccess();
  const access = offerAccess(scope.role, storeAccess);
  const ownOnly = useOwnStoresOnly(scope.role);
  const [state, setState] = useStateFilter();
  const filters = useMemo(() => (state ? { state } : {}), [state]);
  const list = useOfferList(scope.tenantId, filters, access.canRead);
  return (
    <>
      <ViewHead title={t("offers.list.title")}>
        {access.canManage ? (
          <Link className="d-btn d-btn--primary" to={classicOfferPath()}>
            {t("offers.list.create")}
          </Link>
        ) : null}
      </ViewHead>
      {ownOnly ? <p className="d-muted">{t("offers.list.ownStoresNote")}</p> : null}
      <Panel
        id={LIST_H}
        title={t("offers.list.caption")}
        aside={
          <span className="d-sw-filters">
            <FilterSelect
              label={t("offers.filters.state")}
              value={state ?? ""}
              options={[
                ["", t("offers.filters.stateAny")],
                ...OFFER_STATES.map((s) => [s, t(offerStateKey(s))] as const),
              ]}
              onChange={setState}
            />
          </span>
        }
      >
        <ListBody list={list} filtered={Boolean(state)} stores={stores.rows} locale={locale} />
      </Panel>
    </>
  );
}
