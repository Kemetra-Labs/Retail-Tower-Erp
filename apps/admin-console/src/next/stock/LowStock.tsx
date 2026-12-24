import { fillPercent, toneOf, uncheckedCount, viewOf } from "@/attention/lowStockLogic";
import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useT } from "@/i18n";
import type { LowStockList } from "@/lib/low-stock-queries";
import { trimQuantity } from "@/lib/quantity";
import { isTrusted, rowReasonKey } from "@/lib/stockWhyLogic";
import { useState } from "react";
import { Link } from "react-router";
import { ScrollRegion } from "../table";
import { fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import { Pill } from "../ui";
import { SalesOffNote, StockWhyPanel, WhyButton, type WhyTarget } from "./StockWhyPanel";
import type { StockCopy } from "./copy";
import { NotReady } from "./parts";
import { useLowStockList } from "./useStockReads";

/**
 * RT-1733 Low stock (RT-1724 sections 4 and 7, O13): the server's top-N pairs under their reorder
 * level with the server's own totals. No figure is computed here: the totals come from the read
 * (never `items.length`), `unknown` and `negative` pairs are only counted, never listed, and
 * "nothing is low" is said only for a configured, judged list.
 *
 * RTV-61: the band is the one of the recorded figure, so a row whose figure the server does not
 * trust says so beside it, and every row opens "Why?".
 */
function Lead({
  label,
  value,
  urgent,
  unknown,
}: Readonly<{
  label: string;
  value: number;
  urgent?: boolean;
  /** RT-1810 R1: the judgement cannot be made; say "unknown", never show the server's 0. */
  unknown?: string;
}>): React.JSX.Element {
  if (unknown !== undefined) {
    return (
      <div>
        <dt>{label}</dt>
        <dd>
          <span className="d-num d-muted" aria-hidden="true">
            —
          </span>
          <span className="d-sr">{unknown}</span>
        </dd>
      </div>
    );
  }
  return (
    <div className={urgent && value > 0 ? "d-stock-lead-crit" : undefined}>
      <dt>{label}</dt>
      <dd>
        <span className="d-num">{fmtInt(value)}</span>
      </dd>
    </div>
  );
}

function Support({ label, value }: Readonly<{ label: string; value: number }>): React.JSX.Element {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <span className="d-num">{fmtInt(value)}</span>
      </dd>
    </div>
  );
}

/**
 * What needs action leads (Critical, then Below reorder level, large); what only qualifies the
 * judgement follows (items with a level, no stock record, negative stock, small). All six are the
 * server's totals.
 *
 * RT-1810 R1 (DESIGN.md §13.7.4): every total counts evaluated pairs only (`low-stock.yaml`), so
 * with no reorder level configured there are no figures at all (the panel below says what to set
 * up), and when no evaluated pair can be judged the two judgements are unknown, never 0.
 */
export function LowStockBand({
  c,
  list,
}: Readonly<{ c: StockCopy; list: LowStockList }>): React.JSX.Element | null {
  const view = viewOf(list);
  if (view.kind === "unconfigured") return null;
  const unknown = view.kind === "unchecked" ? c.unknown : undefined;
  return (
    <section className="d-panel d-stock-sum" aria-label={c.tLow}>
      <dl className="d-stock-lead">
        <Lead label={c.critical} value={list.criticalCount} urgent unknown={unknown} />
        <Lead label={c.belowLevel} value={list.belowReorderCount} unknown={unknown} />
      </dl>
      <dl className="d-leaders d-stock-support">
        <Support label={c.checked} value={list.evaluatedCount} />
        <Support label={c.noRecord} value={list.unknownOnHandCount} />
        <Support label={c.negative} value={list.negativeOnHandCount} />
      </dl>
      <p className="d-caveat d-stock-cav">{c.lowCaveat}</p>
    </section>
  );
}

function ProductCell({
  item,
  onWhy,
}: Readonly<{
  item: LowStockList["items"][number];
  onWhy: (target: WhyTarget) => void;
}>): React.JSX.Element {
  const t = useT();
  const reason = rowReasonKey(item.trust);
  return (
    <td className="em">
      <span className="d-why">
        <bdi>{item.productName}</bdi>
        <WhyButton target={item} onOpen={onWhy} />
      </span>
      {isTrusted(item.trust) ? null : (
        <span className="d-reorder-sub d-muted">{t("stockWhy.notReliable")}</span>
      )}
      {reason ? <span className="d-reorder-sub d-why-reason d-muted">{t(reason)}</span> : null}
    </td>
  );
}

function Rows({
  c,
  list,
  onWhy,
}: Readonly<{
  c: StockCopy;
  list: LowStockList;
  onWhy: (target: WhyTarget) => void;
}>): React.JSX.Element {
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
              <tr
                key={`${item.storeId}/${item.productId}`}
                className={tone === "critical" ? "d-stock-row-crit" : undefined}
              >
                <ProductCell item={item} onWhy={onWhy} />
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
            <Link className="d-btn d-btn--sm" to="/next/products">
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
  const [why, setWhy] = useState<WhyTarget | null>(null);
  const wait = NotReady({ c, state, label: c.tLow, height: 260 });
  if (wait) return wait;
  if (state.status !== "ready") return <></>;
  const list = state.data;
  return (
    <>
      <LowStockBand c={c} list={list} />
      <Panel
        id="d-stock-low-h"
        title={c.tLow}
        aside={
          list.items.length > 0 ? c.lowShown(list.items.length, list.belowReorderCount) : c.lowSub
        }
      >
        {/* Said for an empty list too: an item that is really low can then be missing from it. */}
        {viewOf(list).kind === "unconfigured" ? null : (
          <SalesOffNote salesLowerStock={list.salesLowerStock} body="stockWhy.salesOff.low" />
        )}
        {list.items.length > 0 ? <Rows c={c} list={list} onWhy={setWhy} /> : null}
        {why ? <StockWhyPanel target={why} onClose={() => setWhy(null)} /> : null}
        <Empty c={c} list={list} productsLink={productsLink} />
        {list.truncated ? <p className="d-stock-foot d-muted">{c.chooseStore}</p> : null}
      </Panel>
    </>
  );
}
