import { type MessageKey, useLocale, useT } from "@/i18n";
import type {
  DomainSummary,
  PostingBacklogItem,
  ReconciliationRunView,
} from "@/lib/erp-status-queries";
import {
  type ConnectionRow,
  domainKey,
  domainStatusView,
  erpNodeView,
  mismatchEntries,
  postingKindKey,
  reachabilityKey,
  runStatusView,
  runTriggerKey,
  signalView,
  unreachableRows,
} from "@/lib/erpStatusLogic";
import {
  type ConnectionsState,
  type ListState,
  type PanelState,
  type SummaryState,
  useConnections,
  usePostingBacklog,
  useReconciliationRuns,
  useSyncSummary,
} from "@/lib/useErpStatus";
import { Link } from "react-router";
import { dateTimeLabel } from "../today/format";
import type { ScopeStoreRow } from "../types";
import { Pill, type PillKind } from "../ui";
import { HeldSales } from "./HeldSales";
import { QueueBody } from "./Queue";
import type { BooksCopy } from "./copy";
import { BooksPanel, FailureBlock, Loading, Mono, StatusPill, StoreName } from "./parts";
import { useStockRunCopy } from "./stockRunCopy";

/**
 * RT-1785 (Books B1) the Sync view (RT-1746 plan 2.1, 3.1): the sale pipeline, the connector
 * connection, the per-domain sync summary, ERPNext's rejected postings and the stock
 * reconciliation runs, all on the existing `erp-status` reads (`lib/useErpStatus`). Read only.
 * Honesty rules of RT-560: "no signal" never reads connected (A-1, A-2), version and reachability are
 * the connector's own dated report (A-3), there is no combined "ERP OK" (A-4), and the server's
 * English `detail` is never shown: each tile's sentence is built here (RT-1810, RT-1812). The
 * connection is tenant-wide; the other reads follow the store filter.
 */
interface Props {
  c: BooksCopy;
  tenantId: string | null;
  storeId: string;
  /** False for a malformed store filter: the store-narrowed reads are never sent. */
  valid: boolean;
  stores: readonly ScopeStoreRow[];
  allowed: ReadonlySet<string>;
  /** RTV-118: only the owner releases a held sale. */
  isOwner: boolean;
}

const ENV_KEYS: Readonly<Record<string, MessageKey>> = {
  dev: "erp.env.dev",
  staging: "erp.env.staging",
  pilot: "erp.env.pilot",
  prod: "erp.env.prod",
};

const envKey = (env: string): MessageKey =>
  Object.hasOwn(ENV_KEYS, env) ? (ENV_KEYS[env] as MessageKey) : "erp.env.unknown";

const RAIL_PILL: Readonly<Record<string, PillKind>> = {
  ok: "ok",
  attention: "warn",
  failed: "crit",
  unknown: "unknown",
};

/** POS → server → ERPNext, each node's fact in words; POS and server have no read here. */
function Pipeline({
  c,
  connections,
  summary,
  filtered,
  repairHref,
}: Readonly<{
  c: BooksCopy;
  connections: ConnectionsState;
  summary: SummaryState;
  filtered: boolean;
  repairHref: string;
}>): React.JSX.Element {
  const t = useT();
  const down = unreachableRows(connections.rows);
  const noConnector = !connections.isLoading && !connections.error && connections.rows.length === 0;
  const domains = summary.summary?.domains ?? [];
  const erp = erpNodeView(
    {
      domains,
      noConnector,
      filtered,
      failed: Boolean(summary.error),
      isLoading: summary.isLoading,
    },
    down.length > 0,
  );
  const nodes: ReadonlyArray<readonly [string, string, React.ReactNode]> = [
    ["pos", "unknown", t("erp.pipeline.pos.notRead")],
    [
      "server",
      "unknown",
      t.rich("erp.pipeline.server.noCount", {
        link: <Link to={repairHref}>{t("erp.pipeline.server.repairLink")}</Link>,
      }),
    ],
    ["erp", erp.status, t(erp.factKey)],
  ];
  const names: Readonly<Record<string, MessageKey>> = {
    pos: "pipelineRail.node.pos",
    server: "pipelineRail.node.server",
    erp: "pipelineRail.node.erp",
  };
  return (
    <BooksPanel id="d-books-pipe-h" title={c.pipelineTitle}>
      <ol className="d-books-rail">
        {nodes.map(([id, status, fact]) => (
          <li key={id}>
            <Pill kind={RAIL_PILL[status] ?? "unknown"}>{t(names[id] as MessageKey)}</Pill>
            <span>{fact}</span>
          </li>
        ))}
      </ol>
      {down.length > 0 ? <p className="d-books-note d-crit">{t("erp.linkDown.note")}</p> : null}
    </BooksPanel>
  );
}

function Reported({
  at,
  children,
}: Readonly<{ at: string | null | undefined; children: React.ReactNode }>) {
  const t = useT();
  const locale = useLocale();
  return (
    <span className="d-books-stack">
      {children}
      {at ? (
        <small className="d-muted">
          {t.rich("erp.conn.reportedAt", {
            time: <span className="d-tnum">{dateTimeLabel(at, locale)}</span>,
          })}
        </small>
      ) : null}
    </span>
  );
}

function ConnectionCard({ row }: Readonly<{ row: ConnectionRow }>): React.JSX.Element {
  const t = useT();
  const locale = useLocale();
  const { instance, health } = row;
  return (
    <li className="d-books-card">
      <div className="d-books-cardhead">
        <bdi dir="auto" className="em">
          {instance.display_name}
        </bdi>
        <StatusPill view={signalView(row.signal)} />
      </div>
      <dl className="d-kv">
        <dt>{t("erp.conn.col.environment")}</dt>
        <dd>{t(envKey(instance.environment))}</dd>
        <dt>{t("erp.conn.col.site")}</dt>
        <dd>
          <Mono value={instance.erpnext_site_ref} />
        </dd>
        <dt>{t("erp.conn.col.lastSeen")}</dt>
        <dd>
          {!health ? (
            t("erp.conn.unknown")
          ) : health.lastSeenAt ? (
            <span className="d-tnum">{dateTimeLabel(health.lastSeenAt, locale)}</span>
          ) : (
            t("erp.conn.never")
          )}
        </dd>
        <dt>{t("erp.conn.col.version")}</dt>
        <dd>
          {health ? (
            <Reported at={health.reportedFieldsAt}>
              {health.connectorVersion ? (
                <Mono value={health.connectorVersion} />
              ) : (
                t("erp.reported.notReported")
              )}
            </Reported>
          ) : (
            t("erp.conn.unknown")
          )}
        </dd>
        <dt>{t("erp.conn.col.reachable")}</dt>
        <dd>
          {health ? (
            <Reported at={health.reportedFieldsAt}>
              {t(reachabilityKey(health.erpnextReachable))}
            </Reported>
          ) : (
            t("erp.conn.unknown")
          )}
        </dd>
      </dl>
      {instance.disabled_at ? (
        <p className="d-muted">{t("erp.conn.registrationDisabled")}</p>
      ) : null}
    </li>
  );
}

function PanelFailure({ c, state }: Readonly<{ c: BooksCopy; state: PanelState }>) {
  if (state.error) return <FailureBlock c={c} failure={state.error} retry={state.retry} />;
  if (state.inlineError)
    return <FailureBlock c={c} failure={state.inlineError} retry={state.retry} />;
  return null;
}

/** C2 health could not be read: the cards fall back to no signal, and the panel says why. */
function HealthFailed({ c, retry }: Readonly<{ c: BooksCopy; retry: () => void }>) {
  const t = useT();
  return (
    <p className="d-muted d-books-note">
      {t("erp.conn.healthFailed")}{" "}
      <button type="button" className="d-btn d-btn--sm" onClick={retry}>
        {c.retry}
      </button>
    </p>
  );
}

function Connection({ c, state }: Readonly<{ c: BooksCopy; state: ConnectionsState }>) {
  let body: React.ReactNode;
  if (state.isLoading) body = <Loading c={c} />;
  else if (state.error) body = null;
  else if (state.rows.length === 0) body = <p className="d-muted">{c.connectionNone}</p>;
  else
    body = (
      <ul className="d-books-cards">
        {state.rows.map((row) => (
          <ConnectionCard key={row.instance.id} row={row} />
        ))}
      </ul>
    );
  return (
    <BooksPanel id="d-books-conn-h" title={c.connectionTitle}>
      <PanelFailure c={c} state={state} />
      {state.healthFailed ? <HealthFailed c={c} retry={state.retry} /> : null}
      {body}
    </BooksPanel>
  );
}

/**
 * RT-1810 / RT-1812: a tile's sentence is built here from `status`, `headlineCount` and
 * `latestRun`, never the server's English `detail` (DESIGN.md §8). Each count names what it counts
 * and over which window, so it can be read against Today's and the runs' own figures.
 */
function tileFact(c: BooksCopy, domain: DomainSummary): string | null {
  const n = domain.headlineCount;
  // A connector domain with nothing to report: none registered, or all disabled.
  if (domain.domain === "connector_health" && domain.status === "not_available") {
    return c.tileNoConnector;
  }
  if (n === null || n === undefined) return null;
  if (domain.domain === "posting") return c.tilePosting(n);
  if (domain.domain === "reconciliation") return c.tileRecon(n);
  if (domain.domain === "connector_health") return c.tileConnector(n);
  return c.tileCount(n);
}

function DomainTile({
  c,
  domain,
}: Readonly<{ c: BooksCopy; domain: DomainSummary }>): React.JSX.Element {
  const t = useT();
  const locale = useLocale();
  const fact = tileFact(c, domain);
  const run = domain.latestRun;
  return (
    <li className="d-books-tile">
      <h3 className="d-h3">{t(domainKey(domain.domain))}</h3>
      <StatusPill view={domainStatusView(domain.status)} />
      {fact ? <p className="d-tnum">{fact}</p> : null}
      {domain.domain === "reconciliation" && run !== undefined ? (
        <p className="d-muted">
          {run !== null ? (
            <>
              {c.tileLatestRun} {t(runStatusView(run.status).labelKey)} ·{" "}
              <span className="d-tnum">{dateTimeLabel(run.at, locale)}</span>
            </>
          ) : (
            c.tileNoRun
          )}
        </p>
      ) : null}
    </li>
  );
}

function Summary({ c, state }: Readonly<{ c: BooksCopy; state: SummaryState }>) {
  const t = useT();
  const locale = useLocale();
  const domains = state.summary?.domains ?? [];
  // RTV-92: documents that wait for the opening are not a broken connection.
  const waitSince = state.summary?.booksOpeningWaitSince;
  let body: React.ReactNode = null;
  if (state.isLoading) body = <Loading c={c} />;
  else if (!state.error && domains.length === 0)
    body = <p className="d-muted">{t("erp.summary.empty")}</p>;
  else if (!state.error)
    body = (
      <ul className="d-books-tiles">
        {domains.map((d) => (
          <DomainTile key={d.domain} c={c} domain={d} />
        ))}
      </ul>
    );
  return (
    <BooksPanel id="d-books-sum-h" title={c.summaryTitle} note={c.summaryNote}>
      <PanelFailure c={c} state={state} />
      {waitSince ? (
        <p className="d-books-note" data-testid="opening-wait">
          {t("erp.summary.openingWait", { at: dateTimeLabel(waitSince, locale) })}
        </p>
      ) : null}
      {body}
    </BooksPanel>
  );
}

function Backlog({ c, list }: Readonly<{ c: BooksCopy; list: ListState<PostingBacklogItem> }>) {
  const t = useT();
  const locale = useLocale();
  return (
    <BooksPanel id="d-books-backlog-h" title={c.backlogTitle} note={c.backlogNote}>
      <QueueBody
        c={c}
        list={list}
        caption={c.backlogTitle}
        empty={<p className="d-muted">{t("erp.backlog.empty")}</p>}
        head={[
          t("erp.backlog.col.kind"),
          t("erp.backlog.col.externalId"),
          t("erp.backlog.col.rejectionClass"),
          t("erp.backlog.col.deadLetteredAt"),
        ]}
        row={(item) => (
          <tr key={item.postingStatusId}>
            <td>{t(postingKindKey(item.kind))}</td>
            <td className="em">
              <Mono value={item.externalId} />
            </td>
            <td>
              {item.rejectionClass ? (
                <Mono value={item.rejectionClass} />
              ) : (
                <span className="d-muted">{t("erp.backlog.notRecorded")}</span>
              )}
            </td>
            <td>
              <span className="d-tnum">{dateTimeLabel(item.deadLetteredAt, locale)}</span>
            </td>
          </tr>
        )}
      />
    </BooksPanel>
  );
}

function Mismatches({ c, run }: Readonly<{ c: BooksCopy; run: ReconciliationRunView }>) {
  const t = useT();
  // RT-1810: no run stores per-class counts today (its summary holds only the bin-view report), so
  // an absent or empty summary is "not recorded", never "none": the open results are counted in
  // the Reconciliation tile, across all runs.
  const entries = mismatchEntries(run.mismatchSummary);
  if (entries.length === 0) return <span className="d-muted">{c.runNoSummary}</span>;
  return (
    <span className="d-books-stack">
      {entries.map(([kind, count]) => (
        <span key={kind}>
          {t.rich("erp.runs.mismatch", { kind: <Mono value={kind} />, count })}
        </span>
      ))}
    </span>
  );
}

function Runs({
  c,
  list,
  stores,
  diffLink,
}: Readonly<{
  c: BooksCopy;
  list: ListState<ReconciliationRunView>;
  stores: readonly ScopeStoreRow[];
  diffLink: boolean;
}>) {
  const t = useT();
  const locale = useLocale();
  const words = useStockRunCopy();
  return (
    <BooksPanel id="d-books-runs-h" title={c.runsTitle} note={c.runsNote}>
      <QueueBody
        c={c}
        list={list}
        caption={c.runsTitle}
        empty={<p className="d-muted">{t("erp.runs.empty")}</p>}
        head={[
          t("erp.runs.col.store"),
          t("erp.runs.col.trigger"),
          t("erp.runs.col.status"),
          t("erp.runs.col.startedAt"),
          t("erp.runs.col.mismatches"),
        ]}
        row={(run) => (
          <tr key={run.runId}>
            <td className="em">
              {diffLink ? (
                <Link to={`/next/stock/diff/${run.storeId}`}>
                  <StoreName c={c} stores={stores} id={run.storeId} />
                </Link>
              ) : (
                <StoreName c={c} stores={stores} id={run.storeId} />
              )}
            </td>
            <td>{t(runTriggerKey(run.trigger))}</td>
            <td>
              <StatusPill view={runStatusView(run.status)} />
            </td>
            <td>
              <span className="d-tnum">{dateTimeLabel(run.startedAt, locale)}</span>
            </td>
            <td>
              <span className="d-books-stack">
                <Mismatches c={c} run={run} />
                <Link className="d-books-runlink" to={`/next/books/sync/${run.runId}`}>
                  {words.view}
                </Link>
              </span>
            </td>
          </tr>
        )}
      />
    </BooksPanel>
  );
}

/** A malformed store filter is never sent: each store-narrowed panel reads "not available". */
function Unavailable({ c, title, id }: Readonly<{ c: BooksCopy; title: string; id: string }>) {
  return (
    <BooksPanel id={id} title={title}>
      <p className="d-muted">{c.storeNotAvailable}</p>
    </BooksPanel>
  );
}

export function Sync({
  c,
  tenantId,
  storeId,
  valid,
  stores,
  allowed,
  isOwner,
}: Readonly<Props>): React.JSX.Element {
  const c3 = { tenantId, storeId, enabled: valid };
  const connections = useConnections({ tenantId, storeId: "", enabled: true });
  const summary = useSyncSummary(c3);
  const backlog = usePostingBacklog(c3);
  const runs = useReconciliationRuns(c3);
  return (
    <div className="d-books-sync">
      <div className="d-stack">
        <Pipeline
          c={c}
          connections={connections}
          summary={summary}
          filtered={valid && storeId !== ""}
          repairHref="/next/books/repair"
        />
        <Connection c={c} state={connections} />
        {valid ? (
          <Summary c={c} state={summary} />
        ) : (
          <Unavailable c={c} title={c.summaryTitle} id="d-books-sum-h" />
        )}
      </div>
      <div className="d-stack">
        {valid ? <HeldSales c={c} query={c3} stores={stores} isOwner={isOwner} /> : null}
        {valid ? (
          <Backlog c={c} list={backlog} />
        ) : (
          <Unavailable c={c} title={c.backlogTitle} id="d-books-backlog-h" />
        )}
        {valid ? (
          <Runs c={c} list={runs} stores={stores} diffLink={allowed.has("/stock-discrepancies")} />
        ) : (
          <Unavailable c={c} title={c.runsTitle} id="d-books-runs-h" />
        )}
      </div>
    </div>
  );
}
