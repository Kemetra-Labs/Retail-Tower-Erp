import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { DateTime, useT } from "@/i18n";
import { compareCodeUnits } from "@/lib/compare";
import { usePeopleNames } from "@/lib/usePeopleNames";
import type { WriteOffRequest, WriteOffRequestState } from "@/lib/write-off-queries";
import { inventoryStatusKey } from "@/stock-core/inventoryReadLogic";
import { useCreateWriteOff, useWriteOff, useWriteOffList } from "@/stock-core/useWriteOffs";
import {
  EMPTY_DRAFT,
  LIST_STATES,
  NEW_PANEL,
  type WriteOffDraft,
  batchShortfalls,
  daysBetween,
  draftFrom,
  isApproverRole,
  isWriteOffLine,
  listStateOf,
  requestPath,
} from "@/stock-core/writeOffLogic";
import { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { Mono } from "../panel/Mono";
import { usePanelDraft } from "../panel/draft";
import { PANEL_PARAM } from "../panel/param";
import { useOpenCreated } from "../panel/useOpenCreated";
import { type PanelFocus, pushedPanelState, usePanel } from "../panel/usePanel";
import { fmtQty } from "../quantity";
import { Panel } from "../today/parts";
import { Button, ConfirmDialog } from "../ui";
import { RequestReason, RowKindFacts, peopleOf } from "./RequestKindFacts";
import { useStoreNames } from "./Transfers";
import { WriteOffCreateSheet, WriteOffFrozenSheet } from "./WriteOffCreateSheet";
import { useSelection } from "./WriteOffsApprove";
import type { StockCopy } from "./copy";
import { LoadMore, Loading } from "./parts";
import { useKindCopy } from "./requestKindsCopy";
import { ProductName, ReadFailed, RequestPill, ValueText, Who } from "./writeOffParts";
import { writeOffSeedDraft } from "./writeOffSeed";
import { type WriteOffsCopy, useWriteOffsCopy } from "./writeOffsCopy";
import "./writeoffs.css";

/**
 * RTV-30 Stock > Write-offs: the requests of the stores the caller reaches, one state at a time
 * (waiting first), each row with enough to judge it, and "Record a write-off" in the side sheet.
 * The API decides the stores; an active store narrows the read.
 */
const OPENER = "d-writeoff-new";
const LIST_H = "d-writeoff-list-h";
const FOCUS: PanelFocus = { [NEW_PANEL]: { opener: OPENER, fallback: LIST_H } };
const SHOWN_LINES = 3;

interface RowProps {
  c: WriteOffsCopy;
  row: WriteOffRequest;
  stores: ReadonlyMap<string, string>;
  me: string;
  names: ReadonlyMap<string, string>;
  /** Every product of the row is on screen. */
  all: boolean;
  onShowAll: () => void;
  box: React.ReactNode;
}

function Row({ c, row, stores, me, names, all, onShowAll, box }: Readonly<RowProps>) {
  const storeName = stores.get(row.storeId) ?? c.nameUnknown;
  const kind = useKindCopy(row.kind);
  const lines = all ? row.lines : row.lines.slice(0, SHOWN_LINES);
  const lost = row.lines
    .filter((l) => isWriteOffLine(l.kind))
    .map((l) => l.occurredAt)
    .sort(compareCodeUnits)[0];
  const unknown = [...new Set(row.lines.flatMap((l) => l.unknownValueCause ?? []))];
  const short = batchShortfalls([row]);
  return (
    <li className="d-wo-row">
      {box}
      <p className="d-wo-rowhead">
        <Link className="d-count-rowlink" to={requestPath(row.storeId, row.id)}>
          <bdi>{storeName}</bdi> · <DateTime value={row.createdAt} />
        </Link>
        <span className="d-muted">{c.requestKind[row.kind]}</span>
        <RequestPill c={c} state={row.state} />
      </p>
      <ul className="d-wo-products">
        {lines.map((l) => (
          <li key={l.lineNo}>
            <ProductName c={c} line={l} />
            <Mono value={`${fmtQty(l.quantity)} ${l.stockingUnit}`} />
            <StatusAndBatch
              status={l.kind === "short_close" ? null : l.inventoryStatus}
              code={l.trackingCode}
            />
            {l.recordedBatchQuantity != null ? (
              <span className="d-muted">
                {c.batchRecorded}:{" "}
                <Mono value={`${fmtQty(l.recordedBatchQuantity)} ${l.stockingUnit}`} />
              </span>
            ) : null}
            {short.has(`${row.id}:${l.lineNo}`) ? (
              <span className="d-wo-flag">{c.batchShort}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {row.lines.length > lines.length ? (
        <Button size="sm" variant="text" onClick={onShowAll}>
          {c.moreProducts(row.lines.length - lines.length)}
        </Button>
      ) : null}
      <dl className="d-stock-meta">
        <div>
          <dt>{c.reason}</dt>
          <dd>
            <RequestReason request={row} />
          </dd>
        </div>
        <div>
          <dt>{c.value}</dt>
          <dd>
            <ValueText c={c} value={row.totalValue} />
            {row.totalValue === null && unknown.length > 0
              ? ` (${unknown.map((u) => c.unknownValue[u]).join(", ")})`
              : null}
          </dd>
        </div>
        <div>
          <dt>{c.recordedBy}</dt>
          <dd>
            <Who c={c} id={row.createdBy} me={me} names={names} />
          </dd>
        </div>
        <RowKindFacts c={c} request={row} me={me} people={names} stores={stores} />
        {lost ? (
          <div>
            <dt>{c.lostAt}</dt>
            <dd>
              <DateTime value={lost} />
            </dd>
          </div>
        ) : null}
      </dl>
      {row.blocks.length > 0 ? <p className="d-wo-flag">{c.blocked}</p> : null}
      {row.overlaps.length > 0 ? <p className="d-wo-flag">{kind.overlaps}</p> : null}
    </li>
  );
}

function StatusAndBatch({
  status,
  code,
}: Readonly<{ status: string | null; code: string | null }>): React.JSX.Element {
  const t = useT();
  return (
    <span className="d-muted">
      {status ? t(inventoryStatusKey(status)) : null}
      {code ? (
        <>
          {status ? " · " : null}
          <Mono value={code} />
        </>
      ) : null}
    </span>
  );
}

function Filters({
  c,
  state,
  mine,
  canDecide,
  onChange,
}: Readonly<{
  c: WriteOffsCopy;
  state: WriteOffRequestState;
  mine: boolean;
  canDecide: boolean;
  onChange: (state: WriteOffRequestState, mine: boolean) => void;
}>) {
  return (
    <form className="d-wo-filters" data-dirty-guard="off" onSubmit={(e) => e.preventDefault()}>
      <label className="d-input d-count-filter">
        <span className="d-muted">{c.state}</span>
        <select
          value={state}
          onChange={(e) => onChange(e.target.value as WriteOffRequestState, mine)}
        >
          {LIST_STATES.map((s) => (
            <option key={s} value={s}>
              {c.states[s]}
            </option>
          ))}
        </select>
      </label>
      {state === "pending" && canDecide ? (
        <label className="d-check">
          <input
            type="checkbox"
            checked={mine}
            onChange={(e) => onChange(state, e.target.checked)}
          />
          <span>{c.mine}</span>
        </label>
      ) : null}
    </form>
  );
}

function useFilters(canDecide: boolean) {
  const [params, setParams] = useSearchParams();
  const state = listStateOf(params.get("state"));
  const mine = canDecide && state === "pending" && params.get("mine") === "approve";
  function change(next: WriteOffRequestState, onlyMine: boolean): void {
    const p = new URLSearchParams(params);
    if (next === "pending") p.delete("state");
    else p.set("state", next);
    if (onlyMine && next === "pending") p.set("mine", "approve");
    else p.delete("mine");
    setParams(p, { replace: true });
  }
  return { state, mine, change, params };
}

/** `?copy=store:request` records an old request again; `?replaces=` sends an expired one again. */
function sourceOf(params: URLSearchParams) {
  const replaces = params.get("replaces");
  const [storeId = "", requestId = ""] = (replaces ?? params.get("copy") ?? "").split(":");
  return storeId && requestId ? { storeId, requestId, replaces: replaces !== null } : null;
}

/** The held request to show as sent: not while a first send is on its way, and still on a resend. */
function useFrozen(write: React.ComponentProps<typeof WriteOffCreateSheet>["write"]) {
  const [frozen, setFrozen] = useState(() => Boolean(write.unknown));
  const now = write.pending ? frozen : Boolean(write.unknown);
  if (now !== frozen) setFrozen(now);
  return now ? write.unknown : undefined;
}

function CreatePanel({
  s,
  c,
  draft,
  write,
  onClose,
  onCreated,
}: Readonly<{
  s: StockCopy;
  c: WriteOffsCopy;
  draft: React.ComponentProps<typeof WriteOffCreateSheet>["draft"];
  write: React.ComponentProps<typeof WriteOffCreateSheet>["write"];
  onClose: () => void;
  onCreated: (storeId: string, requestId: string) => void;
}>) {
  const scope = useOverviewSession();
  const [params] = useSearchParams();
  const source = sourceOf(params);
  const sheet = (start: WriteOffDraft) => (
    <WriteOffCreateSheet
      s={s}
      c={c}
      write={write}
      draft={draft}
      start={start}
      onClose={onClose}
      onCreated={onCreated}
    />
  );
  const frozen = useFrozen(write);
  // RTV-143: a batch handed over by Not selling, read once: the panel's entry holds it. Forward can
  // reopen the entry after the active store changed: a batch of another store is then not filled in.
  const location = useLocation();
  const [held] = useState(() => writeOffSeedDraft(location.state));
  const seeded = scope.activeStoreId && held?.storeId !== scope.activeStoreId ? null : held;
  // A request with no answer is shown as it was sent, whatever the URL asks to copy.
  if (frozen) {
    return (
      <WriteOffFrozenSheet
        c={c}
        write={write}
        draft={draft}
        held={frozen}
        onClose={onClose}
        onCreated={onCreated}
      />
    );
  }
  if (!source) return sheet(seeded ?? EMPTY_DRAFT);
  return <CopiedSheet c={c} s={s} scope={scope} source={source} render={sheet} />;
}

function CopiedSheet({
  c,
  s,
  scope,
  source,
  render,
}: Readonly<{
  c: WriteOffsCopy;
  s: StockCopy;
  scope: ReturnType<typeof useOverviewSession>;
  source: NonNullable<ReturnType<typeof sourceOf>>;
  render: (start: WriteOffDraft) => React.JSX.Element;
}>) {
  const read = useWriteOff(scope, source);
  // A pasted link to a return or a short close has nothing this form could copy.
  if (read.data && read.data.kind !== "write_off") return render(EMPTY_DRAFT);
  if (read.data) return render(draftFrom(read.data, source.replaces ? read.data.id : null));
  if (read.error) {
    return <ReadFailed c={c} error={read.error} retry={read.retry} />;
  }
  return <Loading c={s} />;
}

/** A sent request with no answer: said on the list, with the way back to it and the way to drop it. */
function HeldBanner({
  c,
  storeId,
  onOpen,
  onDiscard,
}: Readonly<{ c: WriteOffsCopy; storeId: string; onOpen: () => void; onDiscard: () => void }>) {
  const [asking, setAsking] = useState(false);
  const stores = useStoreNames(useOverviewSession().tenantId);
  return (
    <div className="d-linebanner d-linebanner--warn" role="alert">
      <span>{c.heldBanner(stores.get(storeId) ?? c.nameUnknown)}</span>
      <Button size="sm" onClick={onOpen}>
        {c.open}
      </Button>
      <Button size="sm" variant="text" onClick={() => setAsking(true)}>
        {c.discardHeld}
      </Button>
      {asking ? (
        <ConfirmDialog
          title={c.discardHeld}
          body={<p>{c.discardHeldBody}</p>}
          confirmLabel={c.discardHeld}
          cancelLabel={c.keepEditing}
          destructive
          onConfirm={() => {
            setAsking(false);
            onDiscard();
          }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </div>
  );
}

function Header({
  c,
  counts,
}: Readonly<{ c: WriteOffsCopy; counts: ReturnType<typeof useWriteOffList>["counts"] }>) {
  if (!counts) return null;
  const { waitingCount, blockedCount, oldestWaitingAt, ownExpiredCount } = counts;
  return (
    <p className="d-wo-counts">
      <span>{c.waiting(waitingCount)}</span>
      {oldestWaitingAt ? (
        <span>{c.oldest(daysBetween(new Date(oldestWaitingAt).getTime(), Date.now()))}</span>
      ) : null}
      {blockedCount > 0 ? <span>{c.blockedCount(blockedCount)}</span> : null}
      {ownExpiredCount > 0 ? (
        <Link to="?state=expired">{c.ownExpired(ownExpiredCount)}</Link>
      ) : null}
    </p>
  );
}

/** Nothing loaded to show: said as empty only when the last read succeeded. */
function EmptyList({
  c,
  list,
  title,
  onClear,
}: Readonly<{
  c: WriteOffsCopy;
  list: ReturnType<typeof useWriteOffList>;
  title: string;
  onClear?: () => void;
}>) {
  if (list.inlineError) {
    return (
      <div className="d-stock-pad">
        <ReadFailed c={c} error={list.inlineError} retry={list.retry} />
      </div>
    );
  }
  return (
    <div className="d-empty">
      <h3>{title}</h3>
      {onClear ? <Button onClick={onClear}>{c.clear}</Button> : null}
    </div>
  );
}

function ListBody({
  s,
  c,
  list,
  filtered,
  offered,
  me,
  onClear,
}: Readonly<{
  s: StockCopy;
  c: WriteOffsCopy;
  list: ReturnType<typeof useWriteOffList>;
  filtered: boolean;
  /** The waiting list: rows may be ticked. */
  offered: boolean;
  me: string;
  onClear: () => void;
}>) {
  const scope = useOverviewSession();
  const stores = useStoreNames(scope.tenantId);
  const names = usePeopleNames(list.rows.flatMap((r) => [r.createdBy, ...peopleOf(r)]));
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const inFull = (row: WriteOffRequest) => row.lines.length <= SHOWN_LINES || expanded.has(row.id);
  const selection = useSelection({
    c,
    tenantId: scope.tenantId,
    userId: me,
    rows: list.rows,
    offered,
    stores,
    shownInFull: inFull,
  });
  function body() {
    if (list.isLoading) return <Loading c={s} height={160} />;
    if (list.error) {
      return (
        <div className="d-stock-pad">
          <ReadFailed c={c} error={list.error} retry={list.retry} />
        </div>
      );
    }
    if (list.rows.length === 0 && !list.hasMore) {
      const empty = filtered ? c.emptyFiltered : c.emptyWaiting;
      return <EmptyList c={c} list={list} title={empty} onClear={filtered ? onClear : undefined} />;
    }
    return (
      <>
        {selection.tools}
        <ul className="d-wo-list" aria-label={c.caption}>
          {list.rows.map((row) => (
            <Row
              key={row.id}
              c={c}
              row={row}
              stores={stores}
              me={me}
              names={names}
              all={inFull(row)}
              onShowAll={() => setExpanded((x) => new Set([...x, row.id]))}
              box={selection.boxOf?.(row, inFull(row))}
            />
          ))}
        </ul>
        {selection.bar}
        {list.inlineError ? (
          <div className="d-stock-pad">
            <ReadFailed c={c} error={list.inlineError} retry={list.retry} />
          </div>
        ) : null}
        <LoadMore c={s} list={list} label={c.loadMore} />
      </>
    );
  }
  // One place for the run's results, so a filter change does not move or hide them.
  return (
    <>
      {selection.results}
      {body()}
    </>
  );
}

/** Opens the form blank: a closed one can leave what it copied in the address (a pasted link). */
function useOpenBlank(open: (value: string) => boolean): () => void {
  const [params, setParams] = useSearchParams();
  return () => {
    if (!params.has("copy") && !params.has("replaces")) {
      open(NEW_PANEL);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete("copy");
    next.delete("replaces");
    next.set(PANEL_PARAM, NEW_PANEL);
    setParams(next, { state: pushedPanelState });
  };
}

export function WriteOffs({ s }: Readonly<{ s: StockCopy }>): React.JSX.Element {
  const c = useWriteOffsCopy();
  const scope = useOverviewSession();
  const me = useShell().adapter.userId ?? "";
  const role = useActiveContextValue().context?.active_role_code ?? null;
  const canDecide = isApproverRole(role);
  const { state, mine, change } = useFilters(canDecide);
  const list = useWriteOffList(scope, { state, ...(mine ? { canApprove: true } : {}) });
  const write = useCreateWriteOff<WriteOffDraft>(scope.tenantId, me);
  const shows = (value: string) => value === NEW_PANEL;
  const panel = usePanel(FOCUS, shows);
  const draft = usePanelDraft(panel, shows);
  const openCreated = useOpenCreated(NEW_PANEL);
  const openBlank = useOpenBlank(panel.open);
  return (
    <>
      {canDecide ? null : <p className="d-muted">{c.staff}</p>}
      {write.unknown && !write.pending && panel.panel !== NEW_PANEL ? (
        <HeldBanner
          c={c}
          storeId={write.unknown.storeId}
          onOpen={() => panel.open(NEW_PANEL)}
          onDiscard={write.discard}
        />
      ) : null}
      <Panel
        id={LIST_H}
        title={c.tab}
        aside={
          <Button id={OPENER} onClick={openBlank}>
            {c.record}
          </Button>
        }
      >
        <Header c={c} counts={list.counts} />
        <Filters c={c} state={state} mine={mine} canDecide={canDecide} onChange={change} />
        <ListBody
          s={s}
          c={c}
          list={list}
          filtered={state !== "pending" || mine}
          offered={state === "pending"}
          me={me}
          onClear={() => change("pending", false)}
        />
      </Panel>
      {panel.panel === NEW_PANEL ? (
        <CreatePanel
          s={s}
          c={c}
          draft={draft}
          write={write}
          onClose={panel.close}
          onCreated={(storeId, id) => openCreated(requestPath(storeId, id))}
        />
      ) : null}
    </>
  );
}
