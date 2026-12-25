import { useOverviewSession } from "@/attention/useOverviewPanels";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type Locale, useT } from "@/i18n";
import type { StockLocation, StockMovement } from "@/lib/inventory-queries";
import {
  type InventoryScope,
  type PagedState,
  type ReadState,
  useStockLocations,
  useStoreMovements,
} from "@/stock-core/inventoryRead";
import {
  integrationStateKey,
  inventoryStatusKey,
  isUuid,
  locationKindKey,
  locationLabel,
  movementProductId,
  movementTypeKey,
} from "@/stock-core/inventoryReadLogic";
import { useProductNames } from "@/stock-core/useCounts";
import { useMemo } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { fmtQty } from "../quantity";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel, fmtInt, shortRef } from "../today/format";
import { Panel } from "../today/parts";
import type { ScopeStores } from "../types";
import { Pill, type PillKind } from "../ui";
import { OnHandProduct } from "./OnHandProduct";
import type { StockCopy } from "./copy";
import { CountReadError, Mono } from "./countParts";
import { LoadMore, Loading, Note, StoreLinks, Unavailable, storesWait } from "./parts";

/**
 * RT-1806 S-B1 (D3) the On hand view of VNext Stock: the stores in scope (`/next/stock/onhand`) and
 * one store's stock locations and movement ledger (`/next/stock/onhand/:storeId`), on the same
 * Backend-Core reads as the classic inventory screens (RT-728). Read-only. The ledger is newest
 * first and keyset paged: Load more keeps the loaded rows when a later page fails. Quantities are
 * the server's exact strings (padding zeros trimmed, never summed). ERPNext book stock is never
 * shown here; the ERP posting state is shown only to the roles that see system detail. A product's
 * on-hand page stays classic until S-B2. Offered where the shell offers the classic `/inventory`.
 */

const onHandPath = (storeId?: string): string =>
  storeId ? `/next/stock/onhand/${storeId}` : "/next/stock/onhand";

// --- Store list ------------------------------------------------------------------------

export function OnHandStores({
  c,
  stores,
  activeStoreId,
}: Readonly<{ c: StockCopy; stores: ScopeStores; activeStoreId: string | null }>) {
  // With an active store the reads are bound to it: only that store is offered (classic picker rule).
  return (
    <Panel id="d-onhand-stores-h" title={c.onHandStores} aside={c.onHandStoresNote}>
      <StoreLinks
        c={c}
        stores={stores}
        activeStoreId={activeStoreId}
        to={onHandPath}
        openLabel={c.openStoreStock}
      />
    </Panel>
  );
}

/** A workspace table with its caption for assistive tech and the measured scroll stop. */
function CaptionTable({
  caption,
  children,
}: Readonly<{ caption: string; children: React.ReactNode }>): React.JSX.Element {
  return (
    <ScrollRegion caption={caption}>
      <table className="d-table">
        <caption className="d-sr">{caption}</caption>
        {children}
      </table>
    </ScrollRegion>
  );
}

// --- Locations -------------------------------------------------------------------------

function LocationsTable({ items }: Readonly<{ items: StockLocation[] }>) {
  const t = useT();
  const caption = t("inventory.locations.caption");
  return (
    <CaptionTable caption={caption}>
      <thead>
        <tr>
          <th scope="col">{t("inventory.locations.col.name")}</th>
          <th scope="col">{t("inventory.locations.col.code")}</th>
          <th scope="col">{t("inventory.locations.col.kind")}</th>
          <th scope="col">{t("inventory.locations.col.active")}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((loc) => (
          <tr key={loc.id}>
            <th scope="row" className="em">
              <bdi dir="auto">{loc.name}</bdi>
            </th>
            <td>
              <Mono value={loc.code} />
            </td>
            <td>{t(locationKindKey(loc.kind))}</td>
            <td>
              <Pill kind={loc.isActive ? "ok" : "warn"}>
                {t(loc.isActive ? "inventory.locations.active" : "inventory.locations.inactive")}
              </Pill>
            </td>
          </tr>
        ))}
      </tbody>
    </CaptionTable>
  );
}

function LocationsBody({
  c,
  read,
}: Readonly<{ c: StockCopy; read: ReadState<{ items: StockLocation[] }> }>) {
  const t = useT();
  if (read.isLoading) return <Loading c={c} height={80} />;
  const keys = {
    failed: "inventory.locations.loadFailed",
    notFound: "inventory.store.notFound",
  } as const;
  const items = read.data?.items ?? [];
  // A failed re-read of an empty list is still a failure: never "no locations" over it.
  const failure = read.error ?? (items.length === 0 ? read.inlineError : undefined);
  if (failure) {
    return (
      <div className="d-stock-pad">
        <CountReadError error={failure} keys={keys} retry={read.retry} retryLabel={c.retry} />
      </div>
    );
  }
  if (items.length === 0) {
    return <p className="d-muted d-stock-pad">{t("inventory.locations.empty")}</p>;
  }
  return (
    <>
      <LocationsTable items={items} />
      {read.inlineError ? (
        <div className="d-stock-pad">
          <CountReadError
            error={read.inlineError}
            keys={keys}
            retry={read.retry}
            retryLabel={c.retry}
          />
        </div>
      ) : null}
    </>
  );
}

function locationsAside(c: StockCopy, read: ReadState<{ items: StockLocation[] }>) {
  // The served list's own counts; none until it answers, none while a re-read has failed.
  if (!read.data || read.inlineError) return undefined;
  const items = read.data.items;
  return c.locationsFacts(fmtInt(items.length), fmtInt(items.filter((l) => l.isActive).length));
}

// --- Ledger ----------------------------------------------------------------------------

const ERP_PILLS: Readonly<Record<string, PillKind>> = {
  confirmed: "ok",
  pending: "info",
  rejected: "crit",
  reconciliation_required: "warn",
  not_posted: "unknown",
  external: "unknown",
  erp_absorbed: "unknown",
  erp_neutral: "unknown",
};

function erpPill(code: StockMovement["integrationState"]): PillKind {
  if (code === null || code === undefined) return "unknown";
  return ERP_PILLS[code] ?? "crit";
}

function ProductCell({
  c,
  storeId,
  movement,
  names,
}: Readonly<{
  c: StockCopy;
  storeId: string;
  movement: StockMovement;
  names: ReadonlyMap<string, string>;
}>) {
  const t = useT();
  const productId = movementProductId(movement);
  if (!productId) return <span className="d-muted">{t("inventory.movements.adhoc")}</span>;
  const name = names.get(productId);
  return (
    <Link to={`${onHandPath(storeId)}/${productId}`}>
      {name === undefined ? (
        <>
          {c.unnamedProduct} <Mono value={shortRef(productId)} />
        </>
      ) : (
        <bdi dir="auto">{name}</bdi>
      )}
    </Link>
  );
}

interface RowProps {
  c: StockCopy;
  storeId: string;
  movement: StockMovement;
  locations: StockLocation[] | undefined;
  names: ReadonlyMap<string, string>;
  showSystem: boolean;
  locale: Locale;
}

function MovementRow({ c, storeId, movement, locations, names, showSystem, locale }: RowProps) {
  const t = useT();
  const location = locationLabel(locations, movement.stockLocationId);
  return (
    <tr>
      <td>
        <span className="d-tnum">{dateTimeYearLabel(movement.occurredAt, locale)}</span>
      </td>
      <td>{t(movementTypeKey(movement.movementType))}</td>
      <td className="em">
        <ProductCell c={c} storeId={storeId} movement={movement} names={names} />
      </td>
      <td className="r" data-testid="onhand-qty">
        <bdi dir="ltr" className="d-num">
          {fmtQty(movement.quantity)}
        </bdi>{" "}
        <span className="d-muted">{movement.stockingUnit}</span>
      </td>
      <td className="d-hide-sm">
        {location ? <bdi dir="auto">{location}</bdi> : t("inventory.value.unknown")}
        {" · "}
        {t(inventoryStatusKey(movement.inventoryStatus))}
      </td>
      <td className="d-hide-sm">
        {movement.reason ? <bdi dir="auto">{movement.reason}</bdi> : t("inventory.value.none")}
      </td>
      {showSystem ? (
        <td className="d-hide-sm">
          <Pill kind={erpPill(movement.integrationState)}>
            {t(integrationStateKey(movement.integrationState))}
          </Pill>
        </td>
      ) : null}
    </tr>
  );
}

function LedgerTable(p: Readonly<Omit<RowProps, "movement"> & { rows: readonly StockMovement[] }>) {
  const t = useT();
  const caption = t("inventory.movements.caption");
  return (
    <CaptionTable caption={caption}>
      <thead>
        <tr>
          <th scope="col">{t("inventory.movements.col.occurredAt")}</th>
          <th scope="col">{t("inventory.movements.col.type")}</th>
          <th scope="col">{t("inventory.movements.col.product")}</th>
          <th scope="col" className="r">
            {t("inventory.movements.col.quantity")}
          </th>
          <th scope="col" className="d-hide-sm">
            {t("inventory.movements.col.position")}
          </th>
          <th scope="col" className="d-hide-sm">
            {t("inventory.movements.col.reason")}
          </th>
          {p.showSystem ? (
            <th scope="col" className="d-hide-sm">
              {t("inventory.movements.col.erp")}
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {p.rows.map((m) => (
          <MovementRow
            key={m.id}
            c={p.c}
            storeId={p.storeId}
            locations={p.locations}
            names={p.names}
            showSystem={p.showSystem}
            locale={p.locale}
            movement={m}
          />
        ))}
      </tbody>
    </CaptionTable>
  );
}

const LEDGER_KEYS = {
  failed: "inventory.movements.loadFailed",
  notFound: "inventory.store.notFound",
} as const;

function LedgerBody(
  p: Readonly<
    Omit<RowProps, "movement" | "names"> & {
      ledger: PagedState<StockMovement>;
      scope: InventoryScope;
    }
  >,
) {
  const t = useT();
  const { c, ledger } = p;
  const ids = useMemo(
    () => [
      ...new Set(ledger.rows.map(movementProductId).filter((id): id is string => Boolean(id))),
    ],
    [ledger.rows],
  );
  const names = useProductNames(p.scope, ids);
  if (ledger.isLoading) return <Loading c={c} height={160} />;
  // A failed re-read of an empty ledger is still a failure: never "no movements" over it.
  const failure = ledger.error ?? (ledger.rows.length === 0 ? ledger.inlineError : undefined);
  if (failure) {
    return (
      <div className="d-stock-pad">
        <CountReadError
          error={failure}
          keys={LEDGER_KEYS}
          retry={ledger.retry}
          retryLabel={c.retry}
        />
      </div>
    );
  }
  if (ledger.rows.length === 0 && !ledger.hasMore) {
    return <p className="d-muted d-stock-pad">{t("inventory.movements.empty")}</p>;
  }
  return (
    <>
      <LedgerTable
        c={c}
        storeId={p.storeId}
        locations={p.locations}
        showSystem={p.showSystem}
        locale={p.locale}
        rows={ledger.rows}
        names={names}
      />
      {/* A failed continuation keeps the rows above and retries at the boundary. */}
      {ledger.inlineError ? (
        <div className="d-stock-pad">
          <CountReadError
            error={ledger.inlineError}
            keys={LEDGER_KEYS}
            retry={ledger.retry}
            retryLabel={c.retry}
          />
        </div>
      ) : null}
      <LoadMore c={c} list={ledger} label={t("inventory.movements.loadMore")} />
    </>
  );
}

// --- One store -------------------------------------------------------------------------

function OnHandStore({
  c,
  storeId,
  storeName,
  countsLink,
  locale,
}: Readonly<{
  c: StockCopy;
  storeId: string;
  storeName: string;
  countsLink: boolean;
  locale: Locale;
}>) {
  const t = useT();
  const session = useOverviewSession();
  const scope: InventoryScope = session;
  const locations = useStockLocations({ scope, storeId });
  const ledger = useStoreMovements({ scope, storeId });
  const showSystem = canSeeSystemDetail(session.role);
  const other = session.activeStoreId !== null && session.activeStoreId !== storeId;
  return (
    <>
      <div className="d-onhand-head">
        <Link className="d-btn d-btn--text d-btn--sm" to={onHandPath()}>
          <Ic name="arrow" size="sm" className="d-count-backic" />
          {t("inventory.store.back")}
        </Link>
        <p className="d-onhand-title">
          <bdi>{storeName}</bdi>
        </p>
        <p className="d-muted">{t("inventory.note.readOnly")}</p>
        {showSystem ? (
          <p className="d-muted">
            {c.erpBookNote} <Link to="/next/stock/diff">{c.tDiff}</Link>
          </p>
        ) : null}
        {countsLink ? (
          <Link className="d-btn d-btn--text d-btn--sm" to={`/next/stock/counts/${storeId}`}>
            {t("inventory.counts.link")}
          </Link>
        ) : null}
      </div>
      {other ? <Note tone="warn">{c.otherStoreNote}</Note> : null}
      <Panel
        id="d-onhand-locations-h"
        title={t("inventory.locations.title")}
        aside={locationsAside(c, locations)}
      >
        <LocationsBody c={c} read={locations} />
      </Panel>
      <Panel id="d-onhand-ledger-h" title={t("inventory.movements.title")}>
        <p className="d-muted d-stock-pad">{t("inventory.movements.sub")}</p>
        <LedgerBody
          c={c}
          storeId={storeId}
          ledger={ledger}
          locations={locations.data?.items}
          scope={scope}
          showSystem={showSystem}
          locale={locale}
        />
      </Panel>
    </>
  );
}

// --- Routes ----------------------------------------------------------------------------

export function OnHandRoutes({
  c,
  storeId,
  productId,
  stores,
  countsLink,
  allowed,
  locale,
}: Readonly<{
  c: StockCopy;
  storeId: string;
  /** RT-1806 S-B2: one product's on-hand at the store. */
  productId: string | undefined;
  stores: ScopeStores;
  countsLink: boolean;
  allowed: ReadonlySet<string>;
  locale: Locale;
}>): React.JSX.Element {
  const t = useT();
  // A malformed id would be a contract 400: it is never sent.
  if (!isUuid(storeId))
    return <Unavailable title={c.storeNotFoundTitle} body={c.storeNotFoundBody} />;
  // The store must be in the caller's scope before anything is read for it.
  const wait = storesWait(c, stores);
  if (wait) return wait;
  const row = stores.rows.find((r) => r.id === storeId);
  if (!row) return <Unavailable title={c.storeNotFoundTitle} body={c.storeNotFoundBody} />;
  const storeName = row.name ?? shortRef(storeId);
  if (productId !== undefined) {
    if (!isUuid(productId)) {
      return (
        <Unavailable title={t("inventory.product.title")} body={t("inventory.product.notFound")} />
      );
    }
    return (
      <OnHandProduct
        key={`${storeId}/${productId}`}
        c={c}
        storeId={storeId}
        productId={productId}
        storeName={storeName}
        timeZone={row.timezone}
        allowed={allowed}
        locale={locale}
      />
    );
  }
  return (
    <OnHandStore
      key={storeId}
      c={c}
      storeId={storeId}
      storeName={storeName}
      countsLink={countsLink}
      locale={locale}
    />
  );
}
