import { useLocale } from "@/i18n";
import type { PaymentTotal, SalesByProduct } from "@/lib/sales-by-product-queries";
import { type DailyRange, defaultRange, validateRange } from "@/sales-core/dailyLogic";
import { downloadCsv } from "@/sales-core/downloadCsv";
import { buildProductsCsv, productsCsvFilename } from "@/sales-core/productsCsv";
import type { SaleScope } from "@/sales-core/useSales";
import { readAllByProduct, useSalesByProduct } from "@/sales-core/useSalesByProduct";
import { useMemo, useState } from "react";
import { Ic } from "../icons";
import { useSetParams } from "../panel/useSetParams";
import { ScrollRegion } from "../table";
import { Panel } from "../today/parts";
import { Pill } from "../ui";
import { LoadMoreButton } from "../workspace";
import type { SalesCopy } from "./copy";
import { Amt, FailurePanel, Loading } from "./parts";

/**
 * RTV-167 By product: what was sold in a period, by product and unit, highest value first, with the
 * money by payment type and a download of the whole list. Every figure is the server's.
 */
interface Props {
  c: SalesCopy;
  scope: SaleScope;
  storeName: string | null;
  /** Bumped by Refresh so "today" is read again after midnight. */
  clock: number;
}

/** The URL's range, else the same default period as By day. */
function useRange(clock: number): [DailyRange, (patch: Partial<DailyRange>) => void] {
  const [params, set] = useSetParams();
  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute on Refresh
  const fallback = useMemo(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return defaultRange(device ? ["UTC", device] : ["UTC"]);
  }, [clock]);
  const range = {
    from: params.get("from") || fallback.from,
    to: params.get("to") || fallback.to,
  };
  return [range, (patch) => set({ from: patch.from ?? range.from, to: patch.to ?? range.to })];
}

function methodText(c: SalesCopy, method: PaymentTotal["method"]): string {
  const known: Readonly<Record<string, string>> = {
    cash: c.payCash,
    card_external: c.payCard,
    mobile_wallet: c.tenderWallet,
    instapay: c.tenderInstapay,
    voucher: c.payVoucher,
    on_account: c.payOnAccount,
    unrecorded: c.payUnrecorded,
  };
  // A payment type this build does not know yet is shown by its code, never dropped.
  return known[method] ?? method;
}

function RangeBar({
  c,
  range,
  change,
}: Readonly<{ c: SalesCopy; range: DailyRange; change: (patch: Partial<DailyRange>) => void }>) {
  return (
    <form className="d-sales-filters" data-dirty-guard="off" onSubmit={(e) => e.preventDefault()}>
      {(["from", "to"] as const).map((key) => (
        <label key={key} className="d-input d-sales-sel">
          <span className="d-muted">{key === "from" ? c.fromDate : c.toDate}</span>
          <input
            type="date"
            value={range[key]}
            onChange={(e) => e.target.value && change({ [key]: e.target.value })}
          />
        </label>
      ))}
    </form>
  );
}

function Totals({ c, report }: Readonly<{ c: SalesCopy; report: SalesByProduct }>) {
  return (
    <Panel id="d-sales-pay-h" title={c.payTitle}>
      <ScrollRegion caption={c.payTitle} className="d-sales-tablewrap">
        <table className="d-table">
          <caption className="d-sr">{c.payTitle}</caption>
          <thead>
            <tr>
              <th>{c.payType}</th>
              <th className="r">{c.payReceived}</th>
              <th className="r">{c.payGivenBack}</th>
              <th className="r">{c.payNet}</th>
            </tr>
          </thead>
          <tbody>
            {report.payments.map((p) => (
              <tr key={`${p.currencyCode}-${p.method}`}>
                <td>{methodText(c, p.method)}</td>
                <td className="r">
                  <Amt value={p.received} code={p.currencyCode} />
                </td>
                <td className="r">
                  <Amt value={p.givenBack} code={p.currencyCode} />
                </td>
                <td className="r em">
                  <Amt value={p.net} code={p.currencyCode} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      {report.totals.map((t) => (
        <dl key={t.currencyCode} className="d-leaders" aria-label={c.netSales}>
          <div className="d-sales-leader">
            <dt>{c.netSales}</dt>
            <dd>
              <Amt value={t.netSales} code={t.currencyCode} />
            </dd>
          </div>
          {Number(t.otherAdjustments) !== 0 ? (
            <div className="d-sales-leader">
              <dt>{c.otherAdjustments}</dt>
              <dd>
                <Amt value={t.otherAdjustments} code={t.currencyCode} />
              </dd>
            </div>
          ) : null}
          {Number(t.legacyRefunds) !== 0 ? (
            <div className="d-sales-leader">
              <dt>{c.legacyRefunds}</dt>
              <dd>
                <Amt value={t.legacyRefunds} code={t.currencyCode} />
              </dd>
            </div>
          ) : null}
        </dl>
      ))}
    </Panel>
  );
}

function Products({
  c,
  read,
  download,
  onExport,
}: Readonly<{
  c: SalesCopy;
  read: ReturnType<typeof useSalesByProduct>;
  download: Download;
  onExport: () => void;
}>) {
  return (
    <Panel
      id="d-sales-products-h"
      title={c.tProducts}
      aside={
        <button
          type="button"
          className="d-btn d-btn--sm"
          aria-disabled={download === "busy"}
          onClick={() => download !== "busy" && onExport()}
        >
          <Ic name="download" size="sm" />
          {download === "busy" ? c.loadingLabel : c.export}
        </button>
      }
    >
      {download === "failed" ? <p role="alert">{c.downloadFailed}</p> : null}
      {read.moreFailed ? <p role="alert">{c.loadMoreFailed}</p> : null}
      {read.changed ? <output>{c.changedWhileLoading}</output> : null}
      <ScrollRegion caption={c.tProducts} className="d-sales-tablewrap">
        <table className="d-table">
          <caption className="d-sr">{c.tProducts}</caption>
          <thead>
            <tr>
              <th>{c.product}</th>
              <th>{c.unit}</th>
              <th className="r">{c.qtySold}</th>
              <th className="r">{c.qtyReturned}</th>
              <th className="r">{c.qtyNet}</th>
              <th className="r">{c.valueNet}</th>
            </tr>
          </thead>
          <tbody>
            {read.items.map((i) => (
              <tr key={`${i.currencyCode}-${i.productRef ?? i.name}-${i.unit}`}>
                <td>
                  <bdi>{i.name}</bdi>{" "}
                  {i.inCatalog ? null : <Pill kind="unknown">{c.notInCatalog}</Pill>}
                </td>
                <td>
                  <bdi>{i.unit}</bdi>
                </td>
                <td className="r">
                  <span className="d-num">{i.soldQuantity}</span>
                </td>
                <td className="r">
                  <span className="d-num">{i.returnedQuantity}</span>
                </td>
                <td className="r">
                  <span className="d-num">{i.netQuantity}</span>
                </td>
                <td className="r em">
                  <Amt value={i.netValue} code={i.currencyCode} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <div className="d-tfoot">
        <span className="d-muted">{c.shown(read.items.length)}</span>
        {read.hasMore ? (
          <LoadMoreButton
            busy={read.loadingMore}
            onLoad={read.loadMore}
            label={c.loadMore}
            busyLabel={c.loadingLabel}
          />
        ) : null}
      </div>
    </Panel>
  );
}

type Download = "idle" | "busy" | "failed";

export function ByProduct({ c, scope, storeName, clock }: Readonly<Props>): React.JSX.Element {
  const locale = useLocale();
  const [range, change] = useRange(clock);
  const valid = Object.keys(validateRange(range)).length === 0;
  const query = valid
    ? {
        from: range.from,
        to: range.to,
        ...(scope.activeStoreId ? { store_id: scope.activeStoreId } : {}),
      }
    : null;
  const read = useSalesByProduct(scope.tenantId, query);
  const [download, setDownload] = useState<Download>("idle");

  const exportCsv = async () => {
    if (!query) return;
    setDownload("busy");
    try {
      const all = await readAllByProduct(query);
      downloadCsv(
        productsCsvFilename(range.from, range.to),
        buildProductsCsv(all, {
          header: [
            c.tProducts,
            storeName ?? c.allStores,
            `${range.from} – ${range.to}`,
            `${c.productsRule} ${c.caveat}`,
            `${c.asOf} ${new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(all.asOf))}`,
          ],
          notInCatalog: c.notInCatalog,
          method: (m) => methodText(c, m),
        }),
      );
      setDownload("idle");
    } catch {
      setDownload("failed");
    }
  };

  let body: React.JSX.Element;
  if (!valid) {
    body = (
      <FailurePanel c={c} failure={{ kind: "range" }} retry={read.retry} label={c.tProducts} />
    );
  } else if (read.error) {
    body = <FailurePanel c={c} failure={read.error} retry={read.retry} label={c.tProducts} />;
  } else if (!read.report) {
    body = <Loading c={c} height={220} />;
  } else if (read.items.length === 0 && read.report.totals.length === 0) {
    body = (
      <section className="d-panel">
        <div className="d-empty">
          <h3>{c.noSalesTitle}</h3>
        </div>
      </section>
    );
  } else {
    body = (
      <>
        <Totals c={c} report={read.report} />
        <Products c={c} read={read} download={download} onExport={() => void exportCsv()} />
      </>
    );
  }

  return (
    <div className="d-stack">
      <RangeBar c={c} range={range} change={change} />
      <p className="d-caveat d-sales-cav">
        <Ic name="info" size="sm" /> {c.productsRule} {c.caveat}
      </p>
      {body}
    </div>
  );
}
