import { runStatusView } from "@/lib/erpStatusLogic";
import { isZeroQuantity } from "@/lib/reorderSuggestionsLogic";
import type { StockRun as Run, StockResultClass, StockRunResult } from "@/lib/stock-run-queries";
import {
  DEFAULT_RESULT_CLASS,
  type ResultDetail,
  STOCK_RESULT_CLASSES,
  resultClassFilter,
  resultDetail,
  resultTone,
} from "@/lib/stockRunLogic";
import { type ErpQuery, useStockRun, useStockRunResults } from "@/lib/useErpStatus";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import type { SetParams } from "../panel/useSetParams";
import { fmtQty } from "../quantity";
import { FilterSelect } from "../sales/writeParts";
import type { ScopeStoreRow } from "../types";
import { Pill } from "../ui";
import { QueueBody } from "./Queue";
import type { BooksCopy } from "./copy";
import { isRecordRef, outsideStore } from "./logic";
import { FailureBlock, Loading, Mono, StatusPill, StoreName, When } from "./parts";
import { type StockRunCopy, useStockRunCopy } from "./stockRunCopy";

/**
 * RTV-41: one stock reconciliation run's results, product by product (`/next/books/sync/<runId>`).
 * Read only. Every quantity is the server's: nothing is added or subtracted here. A class or reason
 * this build does not know is shown as received, never hidden. A difference is never called false:
 * a movement ERPNext has yet to book still has to be processed, whatever a count already covers.
 */
interface Props {
  c: BooksCopy;
  tenantId: string | null;
  runId: string;
  /** The store filter in force, or "" for all stores. */
  storeId: string;
  /** False for a malformed store filter. */
  valid: boolean;
  stores: readonly ScopeStoreRow[];
  params: URLSearchParams;
  set: SetParams;
  /** Whether this role may open the Repair view. */
  canRepair: boolean;
}

function Qty({ value, unit }: Readonly<{ value: string | null; unit?: string | null }>) {
  if (value === null) return <span className="d-muted">—</span>;
  return (
    <bdi dir="ltr" className="d-num">
      {unit ? `${fmtQty(value)} ${unit}` : fmtQty(value)}
    </bdi>
  );
}

/**
 * A class as a pill; an unknown one reads as its raw value. A gap a count already accounts for is
 * waiting, not a fault, though its class stays `quantity_divergence`.
 */
function ClassPill({
  t,
  value,
  coveredByCount,
}: Readonly<{ t: StockRunCopy; value: string; coveredByCount: boolean }>) {
  if (coveredByCount) return <Pill kind="info">{t.waitingAfterCount}</Pill>;
  const known = (STOCK_RESULT_CLASSES as readonly string[]).includes(value);
  return (
    <Pill kind={resultTone(value)}>
      {known ? t.classes[value as StockResultClass] : <Mono value={value} />}
    </Pill>
  );
}

function Product({
  t,
  row,
  detail,
}: Readonly<{ t: StockRunCopy; row: StockRunResult; detail: ResultDetail }>) {
  return (
    <span className="d-books-stack d-books-resname">
      {row.product ? (
        <bdi dir="auto">{row.product.name}</bdi>
      ) : (
        <span className="d-muted">{t.noProduct}</span>
      )}
      {!row.product && detail.itemRef ? <Mono value={detail.itemRef} /> : null}
      {detail.batchRef ? (
        <small className="d-muted">
          {t.batch} <Mono value={detail.batchRef} />
        </small>
      ) : null}
    </span>
  );
}

interface MeaningProps {
  t: StockRunCopy;
  row: StockRunResult;
  detail: ResultDetail;
  storeId: string;
  canRepair: boolean;
}

/** One reason in words, with where to act on it. */
function reasonLine(code: string, p: Readonly<MeaningProps>): ReactNode {
  const { t, row, detail, storeId, canRepair } = p;
  if (code === "not_settled_since_switch") {
    return (
      <>
        {t.notSettled} <Link to={`/next/stock/counts/${storeId}`}>{t.openCounts}</Link>.
      </>
    );
  }
  if (code === "erp_book_differs") {
    return detail.uncountable ? t.bookDiffersUncountable : t.bookDiffers;
  }
  if (code === "pending_covered_by_count") {
    const same = row.differenceQuantity !== null && isZeroQuantity(row.differenceQuantity);
    return (
      <>
        {same ? t.coveredSame : t.coveredPart}
        {canRepair ? (
          <>
            {` ${t.repairLead} `}
            <Link to="/next/books/repair">{t.repair}</Link>.
          </>
        ) : null}
      </>
    );
  }
  return Object.hasOwn(t.reasons, code) ? t.reasons[code] : t.otherReason(code);
}

/** Why the row reads as it does: its reasons, and what ERPNext should hold when that is known. */
function Meaning(p: Readonly<MeaningProps>) {
  const { t, detail } = p;
  const silent =
    detail.reasons.length === 0 && !detail.untrackedSwitchDifference && detail.expected === null;
  return (
    <span className="d-books-stack d-books-meaning">
      {[...new Set(detail.reasons)].map((code) => (
        <span key={code}>{reasonLine(code, p)}</span>
      ))}
      {detail.untrackedSwitchDifference ? <span>{t.untracked}</span> : null}
      {detail.expected !== null ? (
        <small className="d-muted">
          {t.expected} <Qty value={detail.expected} />
        </small>
      ) : null}
      {silent ? <span className="d-muted">—</span> : null}
    </span>
  );
}

function ResultRow({
  t,
  row,
  storeId,
  canRepair,
}: Readonly<{ t: StockRunCopy; row: StockRunResult; storeId: string; canRepair: boolean }>) {
  const detail = resultDetail(row);
  const units = row.mismatchClass === "uom_mismatch";
  return (
    <tr className="d-books-resrow">
      <td className="em">
        <Product t={t} row={row} detail={detail} />
      </td>
      <td>
        <ClassPill t={t} value={row.mismatchClass} coveredByCount={detail.coveredByCount} />
      </td>
      <td className="r">
        <Qty value={row.retailQuantity} unit={units ? detail.unit : null} />
      </td>
      <td className="r">
        <Qty value={row.erpnextQuantity} unit={units ? detail.erpUnit : null} />
      </td>
      <td className="r">
        <Qty value={row.differenceQuantity} />
      </td>
      <td>
        <Meaning t={t} row={row} detail={detail} storeId={storeId} canRepair={canRepair} />
      </td>
    </tr>
  );
}

function Results({ p, query, run }: Readonly<{ p: Props; query: ErpQuery; run: Run }>) {
  const t = useStockRunCopy();
  const cls = resultClassFilter(p.params.get("class"));
  const list = useStockRunResults(query, run.id, cls);
  const choose = (value: string) => p.set({ class: value === DEFAULT_RESULT_CLASS ? null : value });
  const showAll = (
    <button type="button" className="d-btn d-btn--sm" onClick={() => choose("all")}>
      {t.showAll}
    </button>
  );
  return (
    <>
      <div className="d-books-filters">
        <FilterSelect
          className="d-books-sel"
          label={t.filter}
          value={cls || "all"}
          onChange={choose}
          options={[
            ["all", t.allResults],
            ...STOCK_RESULT_CLASSES.map((c) => [c, t.classes[c]] as const),
          ]}
        />
      </div>
      {cls === DEFAULT_RESULT_CLASS ? (
        <p className="d-muted d-books-note">
          {t.onlyDiffering} {showAll}
        </p>
      ) : null}
      <p className="d-muted d-books-note">{t.differenceHint}</p>
      <QueueBody
        c={p.c}
        list={list}
        notFound={p.c.notAvailable}
        caption={t.caption}
        empty={
          cls ? (
            <p className="d-muted">
              {t.emptyFilter} {showAll}
            </p>
          ) : (
            <p className="d-muted">{t.empty}</p>
          )
        }
        head={[
          t.colProduct,
          t.colResult,
          [t.colRetail, "r"],
          [t.colErpnext, "r"],
          [t.colDifference, "r"],
          t.colMeaning,
        ]}
        row={(row) => (
          <ResultRow key={row.id} t={t} row={row} storeId={run.storeId} canRepair={p.canRepair} />
        )}
      />
    </>
  );
}

/** The run's facts, then its results once it has completed. */
function RunBody({ p, query }: Readonly<{ p: Props; query: ErpQuery }>) {
  const t = useStockRunCopy();
  const state = useStockRun(query, p.runId);
  if (!query.enabled) return <p className="d-muted">{p.c.notAvailable}</p>;
  if (state.isLoading) return <Loading c={p.c} />;
  if (state.error) return <FailureBlock c={p.c} failure={state.error} retry={state.retry} />;
  const run = state.run;
  // A run of a store the filter leaves out is not shown, as its absence would not be.
  if (!run || outsideStore(p.storeId, run.storeId)) {
    return <p className="d-muted">{p.c.notAvailable}</p>;
  }
  return (
    <>
      <p className="d-books-runfacts">
        <span className="em">
          <StoreName c={p.c} stores={p.stores} id={run.storeId} />
        </span>
        <StatusPill view={runStatusView(run.status)} />
        <span>
          {t.started} <When at={run.startedAt} none="erp.runs.status.unknown" />
        </span>
      </p>
      {run.status === "completed" ? <p className="d-muted d-books-note">{t.asOfRun}</p> : null}
      {run.status === "completed" ? <Results p={p} query={query} run={run} /> : null}
      {run.status === "running" ? <p className="d-muted">{t.running}</p> : null}
      {run.status === "failed" ? <p className="d-muted">{t.failed}</p> : null}
    </>
  );
}

export function StockRun(p: Readonly<Props>): React.JSX.Element {
  const t = useStockRunCopy();
  const query = {
    tenantId: p.tenantId,
    storeId: p.storeId,
    enabled: p.valid && isRecordRef(p.runId),
  };
  return (
    <section className="d-panel" aria-labelledby="d-books-run-h">
      <div className="d-panel__h">
        <h2 id="d-books-run-h">{t.title}</h2>
        <span className="m">
          <Link className="d-books-aside" to="/next/books/sync">
            <Ic name="arrow" size="sm" className="d-books-backic" />
            {t.back}
          </Link>
        </span>
      </div>
      <div className="d-books-body">
        <RunBody p={p} query={query} />
      </div>
    </section>
  );
}
