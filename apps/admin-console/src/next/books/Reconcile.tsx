import { type MessageKey, useT } from "@/i18n";
import type {
  BacklogClass,
  BacklogItem,
  MismatchClass,
  ProductReconciliationResult,
  ProductReconciliationRun,
} from "@/lib/product-reconciliation-queries";
import {
  BACKLOG_CLASSES,
  RESULT_CLASSES,
  type RepairPlan,
  backlogRepair,
  classFilter,
  classView,
  detailEntries,
  isRunId,
  runStatusView as reconRunStatusView,
  runTriggerKey as reconTriggerKey,
  resultRepair,
  resultStateView,
  summaryEntries,
  viewStatusView,
} from "@/lib/productReconLogic";
import {
  type ReconScope,
  useBacklog,
  useRunResults,
  useRuns,
} from "@/lib/useProductReconciliation";
import { Link } from "react-router";
import { Ic } from "../icons";
import { allowedLink } from "../links";
import type { SetParams } from "../panel/useSetParams";
import { FilterSelect } from "../sales/writeParts";
import { QueueBody } from "./Queue";
import type { BooksCopy } from "./copy";
import { BooksPanel, Mono, StatusPill, When } from "./parts";

/**
 * RT-1787 (Books B2) the Reconcile view and a run's results page (RT-1746 plan 2.3, 3.1): the
 * tenant's unmapped-product backlog (`?class=`), the product reconciliation run history and one
 * run's classified results, on the classic reads (`lib/useProductReconciliation`). Read only: start
 * a run and the repairs come in W3; until then a repairable line links to the current console. A
 * backlog line without both the suggestion id and version links to Links (RT-733). A malformed run
 * id is never sent, and it reads "not available" exactly as the API's 404 does. Values are shown as
 * received; an unavailable or partial ERPNext view is a reported condition, not a failure (FR-007).
 */
interface ViewProps {
  c: BooksCopy;
  scope: ReconScope;
  params: URLSearchParams;
  set: SetParams;
  allowed: ReadonlySet<string>;
}

/** A class as a pill; an unknown one reads "Unknown" with the raw value beside it. */
function ClassPill({ value }: Readonly<{ value: string }>) {
  const view = classView(value);
  if ((RESULT_CLASSES as readonly string[]).includes(value)) return <StatusPill view={view} />;
  return (
    <span className="d-books-raw">
      <StatusPill view={view} />
      <Mono value={value} />
    </span>
  );
}

/** Per-class counts or a line's detail, as received, ordered by key. */
function Received({
  entries,
  emptyKey,
}: Readonly<{ entries: [string, string][]; emptyKey: MessageKey }>) {
  const t = useT();
  if (entries.length === 0) return <span className="d-muted">{t(emptyKey)}</span>;
  return (
    <ul className="d-books-pairs">
      {entries.map(([key, value]) => (
        <li key={key}>
          {/* One isolated run, so the pair reads key: value in Arabic too. */}
          <Mono value={`${key}: ${value}`} />
        </li>
      ))}
    </ul>
  );
}

/** What a line offers here: Links for a suggestion without its version, else the current console. */
function NextStep({
  c,
  plan,
  classic,
}: Readonly<{ c: BooksCopy; plan: RepairPlan; classic: string | null }>) {
  const t = useT();
  // Links has the same gate as Reconcile (owner, tenant_admin), so whoever sees this line may open it.
  if (plan === "needs-version") {
    return <Link to="/next/books/links?state=suggested">{c.needsVersion}</Link>;
  }
  if (typeof plan === "string" || !classic) {
    return <span className="d-muted">{t("productRecon.none")}</span>;
  }
  return <Link to={classic}>{c.repairClassic}</Link>;
}

function ClassSelect<C extends string>({
  c,
  label,
  classes,
  value,
  onChange,
}: Readonly<{
  c: BooksCopy;
  label: string;
  classes: readonly C[];
  value: C | "";
  onChange: (v: string) => void;
}>) {
  const t = useT();
  return (
    <FilterSelect
      className="d-books-sel"
      label={label}
      value={value}
      onChange={onChange}
      options={[["", c.allClasses], ...classes.map((k) => [k, t(classView(k).labelKey)] as const)]}
    />
  );
}

function FilteredEmpty({
  c,
  filtered,
  text,
  clear,
}: Readonly<{ c: BooksCopy; filtered: boolean; text: string; clear: () => void }>) {
  return (
    <div className="d-empty">
      <h3>{filtered ? c.filteredEmpty : text}</h3>
      {filtered ? (
        <button type="button" className="d-btn d-btn--sm" onClick={clear}>
          {c.clearFilters}
        </button>
      ) : null}
    </div>
  );
}

function BacklogRow({
  c,
  item,
  classic,
}: Readonly<{ c: BooksCopy; item: BacklogItem; classic: string | null }>) {
  const t = useT();
  return (
    <tr>
      <td className="em">
        <Mono value={item.tenantProductId} />
      </td>
      <td>
        <ClassPill value={item.mismatchClass} />
      </td>
      <td>
        {item.erpnextItemRef ? (
          <Mono value={item.erpnextItemRef} />
        ) : (
          <span className="d-muted">{t("productRecon.none")}</span>
        )}
      </td>
      <td className="d-hide-sm">
        <When none="productRecon.runs.notFinished" at={item.observedAt} />
      </td>
      <td>
        <NextStep c={c} plan={backlogRepair(item)} classic={classic} />
      </td>
    </tr>
  );
}

function Backlog({ c, scope, params, set, allowed }: Readonly<ViewProps>) {
  const t = useT();
  const cls = classFilter<BacklogClass>(params.get("class"), BACKLOG_CLASSES);
  const list = useBacklog(scope, cls);
  const classic = allowedLink("/product-reconciliation", allowed);
  return (
    <BooksPanel
      id="d-books-backlog2-h"
      title={t("productRecon.backlog.title")}
      note={t("productRecon.backlog.sub")}
    >
      <ClassSelect
        c={c}
        label={t("productRecon.backlog.col.class")}
        classes={BACKLOG_CLASSES}
        value={cls}
        onChange={(v) => set({ class: v || null })}
      />
      <QueueBody
        c={c}
        list={list}
        caption={t("productRecon.backlog.caption")}
        empty={
          <FilteredEmpty
            c={c}
            filtered={cls !== ""}
            text={t("productRecon.backlog.empty")}
            clear={() => set({ class: null })}
          />
        }
        head={[
          t("productRecon.backlog.col.product"),
          t("productRecon.backlog.col.class"),
          t("productRecon.backlog.col.suggestion"),
          [t("productRecon.backlog.col.observedAt"), "d-hide-sm"],
          t("productRecon.backlog.col.action"),
        ]}
        row={(item) => (
          <BacklogRow key={item.tenantProductId} c={c} item={item} classic={classic} />
        )}
      />
    </BooksPanel>
  );
}

function RunRow({ run }: Readonly<{ run: ProductReconciliationRun }>) {
  const t = useT();
  return (
    <tr>
      <td className="em">
        <When none="productRecon.runs.notFinished" at={run.startedAt} />
      </td>
      <td className="d-hide-sm">{t(reconTriggerKey(run.trigger))}</td>
      <td>
        <StatusPill view={reconRunStatusView(run.status)} />
      </td>
      <td>
        <StatusPill view={viewStatusView(run.erpnextViewStatus)} />
      </td>
      <td className="d-hide-sm">
        <Received entries={summaryEntries(run.summary)} emptyKey="productRecon.runs.noSummary" />
      </td>
      <td>
        <Link to={`/next/books/reconcile/${encodeURIComponent(run.id)}`}>
          {t("productRecon.runs.viewResults")}
        </Link>
      </td>
    </tr>
  );
}

function Runs({ c, scope }: Readonly<Pick<ViewProps, "c" | "scope">>) {
  const t = useT();
  const list = useRuns(scope);
  return (
    <BooksPanel
      id="d-books-reconruns-h"
      title={t("productRecon.runs.title")}
      note={t("productRecon.runs.sub")}
    >
      <QueueBody
        c={c}
        list={list}
        caption={t("productRecon.runs.caption")}
        empty={<p className="d-muted">{t("productRecon.runs.empty")}</p>}
        head={[
          t("productRecon.runs.col.startedAt"),
          [t("productRecon.runs.col.trigger"), "d-hide-sm"],
          t("productRecon.runs.col.status"),
          t("productRecon.runs.col.view"),
          [t("productRecon.runs.col.summary"), "d-hide-sm"],
          t("productRecon.runs.col.results"),
        ]}
        row={(run) => <RunRow key={run.id} run={run} />}
      />
    </BooksPanel>
  );
}

/** `/next/books/reconcile`: the backlog and the run history. */
export function Reconcile(props: Readonly<ViewProps>): React.JSX.Element {
  return (
    <div className="d-stack">
      <p className="d-muted d-books-lead">
        {props.c.tenantWide} {props.c.changesClassic}
      </p>
      <Backlog {...props} />
      <Runs c={props.c} scope={props.scope} />
    </div>
  );
}

function ResultRow({
  c,
  result,
  classic,
}: Readonly<{ c: BooksCopy; result: ProductReconciliationResult; classic: string | null }>) {
  const t = useT();
  const none = <span className="d-muted">{t("productRecon.none")}</span>;
  return (
    <tr>
      <td className="em">
        <ClassPill value={result.mismatchClass} />
      </td>
      <td>{result.tenantProductId ? <Mono value={result.tenantProductId} /> : none}</td>
      <td>{result.erpnextItemRef ? <Mono value={result.erpnextItemRef} /> : none}</td>
      <td>
        <StatusPill view={resultStateView(result.resultState)} />
      </td>
      <td className="d-hide-sm">
        <Received entries={detailEntries(result.detail)} emptyKey="productRecon.none" />
      </td>
      <td>
        <NextStep c={c} plan={resultRepair(result)} classic={classic} />
      </td>
    </tr>
  );
}

function Results({
  c,
  scope,
  params,
  set,
  allowed,
  runId,
}: Readonly<ViewProps & { runId: string }>) {
  const t = useT();
  const cls = classFilter<MismatchClass>(params.get("class"), RESULT_CLASSES);
  const list = useRunResults(scope, runId, cls, true);
  const classic = allowedLink(`/product-reconciliation/runs/${runId}`, allowed);
  return (
    <>
      <ClassSelect
        c={c}
        label={t("productRecon.results.col.class")}
        classes={RESULT_CLASSES}
        value={cls}
        onChange={(v) => set({ class: v || null })}
      />
      <QueueBody
        c={c}
        list={list}
        notFound={c.notAvailable}
        caption={t("productRecon.results.caption")}
        empty={
          <FilteredEmpty
            c={c}
            filtered={cls !== ""}
            text={t("productRecon.results.empty")}
            clear={() => set({ class: null })}
          />
        }
        head={[
          t("productRecon.results.col.class"),
          t("productRecon.results.col.product"),
          t("productRecon.results.col.erpnext"),
          t("productRecon.results.col.state"),
          [t("productRecon.results.col.detail"), "d-hide-sm"],
          t("productRecon.results.col.action"),
        ]}
        row={(result) => <ResultRow key={result.id} c={c} result={result} classic={classic} />}
      />
    </>
  );
}

/** `/next/books/reconcile/<runId>`: one run's classified results on its own page. */
export function RunResults(props: Readonly<ViewProps & { runId: string }>): React.JSX.Element {
  const { c, runId } = props;
  const t = useT();
  const valid = isRunId(runId);
  return (
    <section className="d-panel" aria-labelledby="d-books-results-h">
      <div className="d-panel__h">
        <h2 id="d-books-results-h">
          {valid ? c.resultsOf(runId) : t("productRecon.results.heading")}
        </h2>
        <span className="m">
          <Link className="d-books-aside" to="/next/books/reconcile">
            <Ic name="arrow" size="sm" />
            {c.backToRuns}
          </Link>
        </span>
      </div>
      <div className="d-books-body">
        {valid ? <Results {...props} /> : <p className="d-muted d-books-note">{c.notAvailable}</p>}
      </div>
    </section>
  );
}
