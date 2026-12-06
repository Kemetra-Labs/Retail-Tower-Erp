import {
  fillPercent,
  toneOf,
  trimQuantity,
  uncheckedCount,
  viewOf,
} from "@/attention/lowStockLogic";
import { useOverviewSession } from "@/attention/useOverviewPanels";
import type { LowStockList } from "@/lib/low-stock-queries";
import { Link } from "react-router";
import { ScrollRegion } from "../table";
import { fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import { Pill } from "../ui";
import type { StockCopy } from "./copy";
import { NotReady } from "./parts";
import { useLowStockList } from "./useStockReads";

/**
 * RT-1733 Low stock (RT-1724 sections 4 and 7, O13): the server's top-N pairs under their reorder
 * level with the server's own totals. No figure is computed here: the totals come from the read
 * (never `items.length`), `unknown` and `negative` pairs are only counted, never listed, and
 * "nothing is low" is said only for a configured, judged list.
 */
function Figure({
  label,
  value,
  tone,
}: Readonly<{ label: string; value: number; tone?: "crit" }>): React.JSX.Element {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={tone === "crit" && value > 0 ? "d-crit" : undefined}>
        <span className="d-num">{fmtInt(value)}</span>
      </dd>
    </div>
  );
}

function Band({ c, list }: Readonly<{ c: StockCopy; list: LowStockList }>): React.JSX.Element {
  return (
    <section className="d-panel d-stock-sum" aria-label={c.tLow}>
      <dl className="d-leaders">
        <Figure label={c.belowLevel} value={list.belowReorderCount} />
        <Figure label={c.critical} value={list.criticalCount} tone="crit" />
        <Figure label={c.checked} value={list.evaluatedCount} />
        <Figure label={c.noRecord} value={list.unknownOnHandCount} />
        <Figure label={c.negative} value={list.negativeOnHandCount} />
      </dl>
      <p className="d-caveat d-stock-cav">{c.lowCaveat}</p>
    </section>
  );
}

function Rows({ c, list }: Readonly<{ c: StockCopy; list: LowStockList }>): React.JSX.Element {
  return (
    <ScrollRegion caption={c.tLow}>
      <table className="d-table">
        <caption className="d-sr">{c.tLow}</caption>
        <thead>
          <tr>
            <th>{c.product}</th>
            <th>{c.store}</th>
            <th className="r">
              {c.available} / {c.levelWord}
            </th>
            <th className="d-hide-sm">
              <span className="d-sr">{c.levelWord}</span>
            </th>
            <th>{c.band}</th>
            <th className="d-hide-sm">{c.setBy}</th>
          </tr>
        </thead>
        <tbody>
          {list.items.map((item) => {
            const tone = toneOf(item);
            return (
              <tr key={`${item.storeId}/${item.productId}`}>
                <td className="em">
                  <bdi>{item.productName}</bdi>
                </td>
                <td>
                  <bdi>{item.storeName}</bdi>
                  {item.storeStatus === "inactive" ? (
                    <span className="d-tag"> {c.storeInactive}</span>
                  ) : null}
                </td>
                <td className="r">
                  <bdi dir="ltr" className="d-num">
                    {trimQuantity(item.sellableOnHand)} / {trimQuantity(item.reorderLevel)}
                  </bdi>
                  {item.stockingUnit ? <span className="d-muted"> {item.stockingUnit}</span> : null}
                </td>
                <td className="d-hide-sm">
                  <span className="d-stock-track" aria-hidden="true">
                    <i
                      className={tone === "critical" ? "crit" : undefined}
                      style={{ inlineSize: `${fillPercent(item.levelRatio)}%` }}
                    />
                  </span>
                </td>
                <td>
                  <Pill kind={tone === "critical" ? "crit" : "warn"}>
                    {tone === "critical" ? c.bandCritical : c.bandLow}
                  </Pill>
                </td>
                <td className="d-hide-sm">
                  {item.thresholdSource === "store" ? c.setByStore : c.setByTenant}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function Empty({
  c,
  list,
  productsLink,
}: Readonly<{
  c: StockCopy;
  list: LowStockList;
  productsLink: boolean;
}>): React.JSX.Element | null {
  const view = viewOf(list);
  switch (view.kind) {
    case "list":
      return null;
    case "unconfigured":
      return (
        <div className="d-empty">
          <h3>{c.lowUnconfiguredTitle}</h3>
          <p>{c.lowUnconfiguredBody}</p>
          {productsLink ? (
            <Link className="d-btn d-btn--sm" to="/catalog/products">
              {c.openProducts}
            </Link>
          ) : null}
        </div>
      );
    case "none":
      return (
        <div className="d-empty">
          <h3>{c.lowEmptyTitle}</h3>
          <p>{c.lowEmptyBody}</p>
        </div>
      );
    case "noneChecked":
      return (
        <div className="d-empty">
          <h3>{c.lowNoneTitle}</h3>
          <p>{c.lowNoneChecked(uncheckedCount(list))}</p>
        </div>
      );
    case "unchecked":
      return (
        <div className="d-empty">
          <h3>{c.lowUncheckedTitle}</h3>
          <p>{c.lowUncheckedBody}</p>
        </div>
      );
  }
}

export function LowStock({
  c,
  productsLink,
}: Readonly<{ c: StockCopy; productsLink: boolean }>): React.JSX.Element {
  const session = useOverviewSession();
  const state = useLowStockList(session);
  const wait = NotReady({ c, state, label: c.tLow, height: 260 });
  if (wait) return wait;
  if (state.status !== "ready") return <></>;
  const list = state.data;
  return (
    <>
      <Band c={c} list={list} />
      <Panel id="d-stock-low-h" title={c.tLow} aside={c.lowSub}>
        {list.items.length > 0 ? <Rows c={c} list={list} /> : null}
        <Empty c={c} list={list} productsLink={productsLink} />
        {list.truncated ? (
          <p className="d-stock-foot d-muted">
            {c.firstOf(list.items.length, list.belowReorderCount)}. {c.chooseStore}
          </p>
        ) : null}
      </Panel>
    </>
  );
}
