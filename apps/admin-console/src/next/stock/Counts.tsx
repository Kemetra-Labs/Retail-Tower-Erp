import { useOverviewSession } from "@/attention/useOverviewPanels";
import type { Locale } from "@/i18n";
import type { CountSessionsReadinessBoundary } from "@/lib/count-session-queries";
import { Link } from "react-router";
import { Ic } from "../icons";
import { allowedLink } from "../links";
import { dateTimeLabel, shortRef } from "../today/format";
import { Panel } from "../today/parts";
import type { ScopeStores } from "../types";
import { Pill } from "../ui";
import type { StockCopy } from "./copy";
import { countsPath } from "./countsLogic";
import {
  type CountsAudience,
  type CountsSetting,
  groupBlockers,
  resolveOf,
  subjectOf,
} from "./logic";
import { NotReady } from "./parts";
import { useCountsSetting } from "./useStockReads";

/**
 * RT-1733 Counts (RT-1724 sections 6 and 7, D2, D3, D4 revised). Read-only: the state of Count
 * Sessions and, for an owner or tenant admin whose authority covers every store (or a platform
 * admin), every unmet readiness item grouped by store with the one screen that clears it. Every
 * other reader sees the on or off value alone: the client never shows, and never narrows, a
 * readiness list for them. Switching Count Sessions on or off stays on the current screen.
 */
function Blocker({
  c,
  b,
  allowed,
}: Readonly<{
  c: StockCopy;
  b: CountSessionsReadinessBoundary;
  allowed: ReadonlySet<string>;
}>): React.JSX.Element {
  const subject = subjectOf(b);
  const resolve = resolveOf(b);
  const to = allowedLink(resolve.to, allowed);
  const linkText =
    resolve.kind === "device"
      ? c.resolveDevice
      : resolve.kind === "mappings"
        ? c.resolveMappings
        : c.resolveConnector;
  return (
    <li className="d-stock-blocker">
      <div>
        <span>{c.blocker(b.code, subject.kind)}</span>
        {subject.kind !== "none" ? (
          <div className="d-muted">
            {subject.kind === "device" ? c.deviceWord : c.warehouseWord}:{" "}
            <bdi dir="ltr" className="d-mono">
              {subject.kind === "device" ? shortRef(subject.ref) : subject.ref}
            </bdi>
          </div>
        ) : null}
        {resolve.kind === "connector" ? <div className="d-muted">{c.connectorLine}</div> : null}
      </div>
      {to ? (
        <Link className="d-btn d-btn--text d-btn--sm" to={to}>
          {linkText}
          <Ic name="arrow" size="sm" flip />
        </Link>
      ) : null}
    </li>
  );
}

function Readiness({
  c,
  unmet,
  allowed,
  storeName,
}: Readonly<{
  c: StockCopy;
  unmet: CountSessionsReadinessBoundary[];
  allowed: ReadonlySet<string>;
  storeName: (id: string) => string;
}>): React.JSX.Element {
  if (unmet.length === 0) {
    return (
      <p className="d-stock-ready">
        <Pill kind="ok">{c.readyTitle}</Pill>
      </p>
    );
  }
  return (
    <div className="d-stock-stops">
      <h3>{c.stopsTitle(unmet.length)}</h3>
      <p className="d-muted">{c.stopsBody}</p>
      {groupBlockers(unmet).map((g) => (
        <section
          key={g.storeId ?? "org"}
          aria-label={g.storeId ? storeName(g.storeId) : c.wholeOrg}
        >
          <h4>
            <bdi>{g.storeId ? storeName(g.storeId) : c.wholeOrg}</bdi>
          </h4>
          <ul>
            {g.items.map((b, i) => (
              <Blocker
                key={`${b.code}-${JSON.stringify(b.subject ?? "")}-${i}`}
                c={c}
                b={b}
                allowed={allowed}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Card({
  c,
  setting,
  locale,
  allowed,
  storeName,
  setupTo,
}: Readonly<{
  c: StockCopy;
  setting: CountsSetting;
  locale: Locale;
  allowed: ReadonlySet<string>;
  storeName: (id: string) => string;
  setupTo: string | null;
}>): React.JSX.Element {
  const full = setting.unmet !== null;
  return (
    <Panel id="d-stock-counts-h" title={c.tCounts}>
      <div className="d-stock-state">
        <Pill kind={setting.enabled ? "ok" : "unknown"}>
          {setting.enabled ? c.countsOn : c.countsOff}
        </Pill>
        {full && setting.changedAt ? (
          <span className="d-muted">{c.changedAt(dateTimeLabel(setting.changedAt, locale))}</span>
        ) : null}
      </div>
      {full ? (
        <>
          {/* While on, the state line is all there is; while off, the list or the all-ready line. */}
          {setting.enabled ? null : (
            <Readiness c={c} unmet={setting.unmet ?? []} allowed={allowed} storeName={storeName} />
          )}
          {setupTo ? (
            <p className="d-stock-setup">
              <Link className="d-btn d-btn--sm" to={setupTo}>
                {c.openSetup}
                <Ic name="arrow" size="sm" flip />
              </Link>
              <span className="d-muted"> {c.setupNote}</span>
            </p>
          ) : null}
        </>
      ) : (
        <p className="d-muted d-stock-onoff">{c.onOffOnly}</p>
      )}
    </Panel>
  );
}

function ByStore({
  c,
  stores,
  activeStoreId,
  allowed,
}: Readonly<{
  c: StockCopy;
  stores: ScopeStores;
  activeStoreId: string | null;
  allowed: ReadonlySet<string>;
}>): React.JSX.Element | null {
  if (!allowed.has("/inventory")) return null;
  const rows = stores.rows.filter((s) => activeStoreId === null || s.id === activeStoreId);
  return (
    <Panel id="d-stock-bystore-h" title={c.countsByStore} aside={c.countsByStoreNote}>
      {stores.state === "loading" ? <p className="d-muted d-stock-pad">{c.loadingLabel}</p> : null}
      {stores.state === "error" ? (
        <div className="d-today-readerr d-stock-pad" role="alert">
          <Ic name="alert" size="sm" />
          <span>{c.couldNot}.</span>
          <button type="button" className="d-btn d-btn--sm" onClick={stores.retry}>
            {c.retry}
          </button>
        </div>
      ) : null}
      {stores.state === "ready" && rows.length === 0 ? (
        <p className="d-muted d-stock-pad">{c.noStoresInScope}</p>
      ) : null}
      <ul className="d-stock-stores">
        {rows.map((s) => (
          <li key={s.id}>
            <Link className="d-btn d-btn--text d-btn--sm" to={countsPath(s.id)}>
              <bdi>{s.name ?? s.id}</bdi>
              <span className="d-sr"> — {c.openCounts}</span>
              <Ic name="arrow" size="sm" flip />
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function Counts({
  c,
  audience,
  stores,
  activeStoreId,
  allowed,
  locale,
}: Readonly<{
  c: StockCopy;
  audience: CountsAudience;
  stores: ScopeStores;
  activeStoreId: string | null;
  allowed: ReadonlySet<string>;
  locale: Locale;
}>): React.JSX.Element {
  const session = useOverviewSession();
  const state = useCountsSetting(session, audience);
  const wait = NotReady({ c, state, label: c.tCounts, height: 160 });
  if (wait) return wait;
  if (state.status !== "ready") return <></>;
  const storeName = (id: string) => stores.rows.find((s) => s.id === id)?.name ?? shortRef(id);
  // The activation switch lives on a store's counts page: the active store's, else the first listed.
  const setupStore = activeStoreId ?? stores.rows[0]?.id ?? null;
  const setupTo =
    audience === "full" && setupStore && allowed.has("/inventory")
      ? `/inventory/stores/${setupStore}/counts#counts-activation`
      : null;
  return (
    <>
      <Card
        c={c}
        setting={state.data}
        locale={locale}
        allowed={allowed}
        storeName={storeName}
        setupTo={setupTo}
      />
      <ByStore c={c} stores={stores} activeStoreId={activeStoreId} allowed={allowed} />
    </>
  );
}
