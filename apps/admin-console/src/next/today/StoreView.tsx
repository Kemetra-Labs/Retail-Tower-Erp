import type { DevicesToday } from "@/attention/todayPanels";
import type { RecentSalesPage } from "@/attention/useGlancePanels";
import type { PanelState } from "@/attention/usePanelQuery";
import { Link } from "react-router";
import type { TodayCopy } from "./copy";
import { fmtAmount, shortRef } from "./format";
import { Panel, PanelSkeleton, ReadError } from "./parts";

/**
 * RT-1721 This store (one store in scope): its tills from the device-health read and its latest
 * receipts. Receipts need a store (`store_id` is required by the contract), so they exist only
 * here, never tenant-wide. The Posting column is system detail (owner, tenant admin).
 */
const LEVEL_PILL = { online: "ok", stale: "warn", offline: "crit", unknown: "unknown" } as const;
const POSTING_PILL = {
  posted: "ok",
  pending: "warn",
  failed: "crit",
  unknown: "unknown",
  // RTV-92: history, closed for good. Nothing to do.
  before_books_start: "info",
} as const;

function timeIn(iso: string, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: zone,
    }).format(new Date(iso));
  } catch {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(
      new Date(iso),
    );
  }
}

export function Tills({
  c,
  state,
  storeId,
}: Readonly<{
  c: TodayCopy;
  state: PanelState<DevicesToday>;
  storeId: string;
}>): React.JSX.Element | null {
  if (state.status === "hidden") return null;
  return (
    <Panel id="d-today-tills" title={c.thisStoreTills}>
      {state.status === "loading" ? <PanelSkeleton height={96} label={c.loadingRows} /> : null}
      {state.status === "error" ? (
        <ReadError c={c} requestId={state.requestId} retry={state.retry} />
      ) : null}
      {state.status === "ready" ? (
        <ul className="d-today-tills">
          {state.data.devices
            .filter((d) => d.storeId === storeId)
            .map((d, i) => (
              <li key={d.deviceId} className="d-today-till">
                <span
                  className={`d-dot ${d.liveness === "online" ? "" : `d-dot--${d.liveness === "offline" ? "crit" : "warn"}`}`}
                />
                <span className="nm">{d.label ?? c.till(i + 1)}</span>
                <span className="m">
                  {d.secondsSinceHeartbeat === null ? "" : c.seen(d.secondsSinceHeartbeat)}
                </span>
                <span className={`d-pill d-pill--${LEVEL_PILL[d.liveness]}`}>
                  {c.liveness[d.liveness]}
                </span>
              </li>
            ))}
        </ul>
      ) : null}
    </Panel>
  );
}

export function Receipts({
  c,
  state,
  showPosting,
}: Readonly<{
  c: TodayCopy;
  state: PanelState<RecentSalesPage> | { status: "needs-store" };
  showPosting: boolean;
}>): React.JSX.Element | null {
  if (state.status === "hidden" || state.status === "needs-store") return null;
  return (
    <Panel
      id="d-today-receipts"
      title={c.latestReceipts}
      aside={
        <Link className="d-btn d-btn--text d-btn--sm" to="/sales">
          {c.allReceipts}
        </Link>
      }
    >
      {state.status === "loading" ? <PanelSkeleton height={120} label={c.loadingRows} /> : null}
      {state.status === "error" ? (
        <ReadError c={c} requestId={state.requestId} retry={state.retry} />
      ) : null}
      {state.status === "ready" ? (
        <div
          className="d-tablewrap"
          style={{ border: 0, borderRadius: 0, borderBlockStart: "1px solid var(--d-line)" }}
        >
          <table className="d-table">
            <thead>
              <tr>
                <th scope="col">{c.receiptCol}</th>
                <th scope="col">{c.timeCol}</th>
                <th scope="col" className="r">
                  {c.totalCol("")}
                </th>
                {showPosting ? <th scope="col">{c.postingCol}</th> : null}
              </tr>
            </thead>
            <tbody>
              {state.data.sales.map((s) => (
                <tr key={s.saleRef}>
                  <td>
                    <bdi className="d-mono">{s.saleNumber ?? shortRef(s.saleRef)}</bdi>
                  </td>
                  <td>
                    <span className="d-num">{timeIn(s.occurredAt, state.data.timeZone)}</span>
                  </td>
                  <td className="r">
                    <span className="d-num m">
                      {fmtAmount(s.posTotal, 2)} {c.currency(s.currencyCode)}
                    </span>
                  </td>
                  {showPosting ? (
                    <td>
                      <span className={`d-pill d-pill--${POSTING_PILL[s.erpPostingState]}`}>
                        {c.posting[s.erpPostingState]}
                      </span>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Panel>
  );
}
