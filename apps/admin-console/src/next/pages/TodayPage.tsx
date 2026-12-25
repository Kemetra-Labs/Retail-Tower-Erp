import { type Locale, useLocale } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import { useStoreList } from "@/lib/useStoreList";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { scopeLabel } from "../frame/scopeLabel";
import { Ic } from "../icons";
import { AskSlot } from "../sales/AskSlot";
import { EmailChoice } from "../today/EmailChoice";
import { PostingSplit } from "../today/PostingSplit";
import { Pulse } from "../today/Pulse";
import { Queue } from "../today/Queue";
import { RecordPanel, targetHref } from "../today/RecordPanel";
import { Receipts, Tills } from "../today/StoreView";
import { StoresNow } from "../today/StoresNow";
import { Trend } from "../today/Trend";
import { useTodayCopy } from "../today/copy";
import { rosterState, storeNameOf, timeLabel } from "../today/format";
import { type QueueModel, type QueueRow, SOURCES, type SourceId, buildQueue } from "../today/queue";
import { tillStats } from "../today/tills";
import { useTodayReads } from "../today/useTodayReads";
import { useMinutesSince } from "../useMinutesSince";
import "../today/today.css";
import { HeadTitle } from "./parts";

/**
 * RT-1721 the Today workspace (RT-1719 Today v3): Pulse, Needs you, and Stores now or This store, on
 * existing Backend-Core reads, read-only. The page header (the one `<h1>`) lives here because the
 * routed pages folder is the only place VNext writes one. Reads happen on load, scope change and
 * Refresh only; the local clock below only decides whether to say the figures are old.
 */
const STALE_AFTER_MIN = 10;
const IDS = new Set<string>(SOURCES.map((s) => s.id));

/**
 * When the figures on screen were last read successfully. A Refresh moves the request time at once,
 * but the old figures stay up until the new ones arrive (or the read fails), so "Updated" and the
 * stale warning follow this, not the request.
 */
function useReadAt(reads: Reads): number {
  const [at, setAt] = useState(reads.loadedAt);
  const settled = !reads.fetching && reads.summary.status === "ready";
  useEffect(() => {
    if (settled) setAt(Date.now());
  }, [settled]);
  return at;
}

function findRow(model: QueueModel, id: SourceId | null): QueueRow | undefined {
  if (!id) return undefined;
  return [...model.tiers.flatMap((g) => g.rows), ...model.others].find(
    (r) => r.def.id === id && r.state === "row",
  );
}

type Reads = ReturnType<typeof useTodayReads>;

/** Open shifts in the scope. A truncated summary gives lower bounds, and omits a store it cut off. */
function openFor(reads: Reads): { count: number; more: boolean } | null {
  if (reads.openShifts.status !== "ready") return null;
  const { stores, truncated } = reads.openShifts.data;
  const id = reads.session.activeStoreId;
  const own = id ? stores.filter((s) => s.storeId === id) : stores;
  if (id && own.length === 0 && truncated) return null;
  return { count: own.reduce((a, s) => a + s.open, 0), more: truncated };
}

function deriveToday(reads: Reads, name: (id: string) => string) {
  const devices = reads.devices.status === "ready" ? reads.devices.data : null;
  const tillsOf = (id?: string) => (devices ? tillStats(devices.devices, devices.more, id) : null);
  const openForScope = openFor(reads);
  const ready = reads.figures?.state === "ready" ? reads.figures : null;
  const postedPct =
    reads.showPosting && ready?.posting && ready.posting.received > 0
      ? Math.round((ready.posting.posted / ready.posting.received) * 100)
      : null;
  const postingStores = reads.stores
    .filter((s) => s.failedInWindow > 0)
    .map((s) => ({ id: s.storeRef, name: name(s.storeRef), failed: s.failedInWindow }));
  const showShift =
    reads.readings.stale.status !== "hidden" &&
    SOURCES.find((s) => s.id === "stale")?.canRead(reads.ctx) === true;
  return { tillsOf, openForScope, ready, postedPct, postingStores, showShift };
}

function StaleBanner({
  c,
  minutes,
  disabled,
  onRefresh,
}: Readonly<{
  c: ReturnType<typeof useTodayCopy>;
  minutes: number;
  disabled: boolean;
  onRefresh: () => void;
}>): React.JSX.Element {
  return (
    <output className="d-linebanner d-linebanner--warn">
      <Ic name="info" />
      <span>{c.staleBanner(minutes)}</span>
      <span className="sp" />
      <button
        type="button"
        className="d-btn d-btn--sm"
        aria-disabled={disabled}
        onClick={() => !disabled && onRefresh()}
      >
        {c.refresh}
      </button>
    </output>
  );
}

type TodayCopyT = ReturnType<typeof useTodayCopy>;
type Derived = ReturnType<typeof deriveToday>;

function Layout({
  panel,
  queue,
  side,
  lower,
  single,
}: Readonly<{
  panel: React.ReactNode;
  queue: React.ReactNode;
  side: React.ReactNode;
  lower: React.ReactNode;
  single: boolean;
}>): React.JSX.Element {
  return (
    <>
      {panel ? (
        <>
          <div className="d-today-split">
            <div className="d-stack">
              {queue}
              {single ? lower : null}
            </div>
            {panel}
          </div>
          {single ? null : lower}
        </>
      ) : (
        <div className="d-today-grid">
          <div className="d-stack">
            {queue}
            {single ? lower : null}
          </div>
          <div className="d-stack">{side}</div>
          {single ? null : <div className="d-today-wide">{lower}</div>}
        </div>
      )}
    </>
  );
}

function SelectedPanel({
  c,
  locale,
  reads,
  row,
  name,
  staleMinutes,
}: Readonly<{
  c: TodayCopyT;
  locale: Locale;
  reads: Reads;
  row: QueueRow | undefined;
  name: (id: string) => string;
  staleMinutes: number | null;
}>): React.JSX.Element | null {
  if (!row) return null;
  const reading = reads.readings[row.def.id];
  const storeIds = reading.status === "ready" ? reading.storeIds : [];
  return (
    <RecordPanel
      c={c}
      locale={locale}
      row={row}
      ctx={reads.ctx}
      session={reads.session}
      loadedAt={reads.loadedAt}
      found={reads.found[row.def.id]}
      openShifts={reads.openShifts}
      storeIds={storeIds}
      name={name}
      href={targetHref(row.def.id, storeIds, reads.hrefs.variance)}
      staleMinutes={staleMinutes}
    />
  );
}

function SideCards({
  c,
  locale,
  reads,
  ready,
  postingRow,
  postingStores,
}: Readonly<{
  c: TodayCopyT;
  locale: Locale;
  reads: Reads;
  ready: Derived["ready"];
  postingRow: boolean;
  postingStores: Derived["postingStores"];
}>): React.JSX.Element {
  const single = reads.single;
  return (
    <>
      {single ? (
        <Tills c={c} state={reads.devices} storeId={reads.session.activeStoreId ?? ""} />
      ) : null}
      {ready ? <Trend c={c} locale={locale} figures={ready} /> : null}
      {reads.showPosting && ready?.posting ? (
        <PostingSplit
          c={c}
          split={ready.posting}
          seeFailed={postingRow}
          byStore={single ? [] : postingStores}
        />
      ) : null}
    </>
  );
}

function StaffNotice({ c }: Readonly<{ c: TodayCopyT }>): React.JSX.Element {
  return (
    <>
      <div className="d-wshead">
        <div>
          <h1>{c.title}</h1>
        </div>
      </div>
      <section className="d-panel">
        <div className="d-today-empty" style={{ paddingBlock: "var(--d-6)" }}>
          <div className="d-empty">
            <h3>{c.staffTitle}</h3>
            <p>{c.staffBody}</p>
          </div>
        </div>
      </section>
    </>
  );
}

function PageHead({
  c,
  scopeLabel,
  scopeName,
  stale,
  readAt,
  reads,
  refreshDisabled,
}: Readonly<{
  c: TodayCopyT;
  scopeLabel: string;
  scopeName: string;
  stale: boolean;
  readAt: number;
  reads: Reads;
  refreshDisabled: boolean;
}>): React.JSX.Element {
  return (
    <div className="d-wshead">
      <HeadTitle title={c.title} showing={scopeLabel} scopeName={scopeName}>
        <span className={stale ? "d-crit" : undefined}>
          {stale ? c.staleAsOf(timeLabel(readAt)) : c.updated(timeLabel(readAt))}
        </span>
        {reads.erp ? (
          <span className="d-today-status">
            <span className={`d-dot ${reads.erp === "ok" ? "" : "d-dot--warn"}`} />
            {c.erp}: {c.erpState[reads.erp]}
          </span>
        ) : null}
      </HeadTitle>
      <div className="act">
        <button
          type="button"
          className="d-btn d-today-refresh"
          aria-label={c.refresh}
          aria-disabled={refreshDisabled}
          onClick={() => {
            if (!refreshDisabled) reads.refresh();
          }}
        >
          <Ic name="retry" />
          <span className="lbl">{reads.fetching ? c.refreshing : c.refresh}</span>
        </button>
        <output className="d-sr">{reads.fetching ? c.refreshing : ""}</output>
      </div>
    </div>
  );
}

export default function TodayPage(): React.JSX.Element {
  const shellCopy = useCopy();
  const c = useTodayCopy();
  const locale = useLocale();
  const { adapter, pickScope } = useShell();
  const reads = useTodayReads();
  const stores = adapter.useStores();
  const rate = useRateLimit();
  const [params] = useSearchParams();
  const readAt = useReadAt(reads);
  const minutes = useMinutesSince(readAt);
  const stale = minutes >= STALE_AFTER_MIN;

  // RT-1810: names come from the tenant's whole store list too (not only the scope menu's, which a
  // stale grant can narrow), so a live store is never called "no longer listed".
  const roster = useStoreList(reads.session.tenantId);
  const names = useMemo(() => {
    const all = roster.result?.kind === "rows" ? roster.result.rows : [];
    return new Map([...all, ...stores.rows].map((s) => [s.id, s.name ?? ""]));
  }, [roster.result, stores.rows]);
  // Only "ready" once the full store list was read: an id missing from a partial list is not proof
  // that the store is gone, so it shows "—" while loading or after a failed read.
  const namesState = rosterState(roster);
  // RT-1810: a store the list does not name (removed, or outside the list) is said in words, never
  // as a UUID tail; until the list is read it is "—".
  const unlisted = new Map<string, number>();
  const name = (id: string): string =>
    storeNameOf(c, id, names, namesState, adapter.scope.storeId, adapter.scope.storeName, unlisted);

  const model = buildQueue(reads.ctx, reads.readings);
  const requested = params.get("sel");
  const selected = requested && IDS.has(requested) ? (requested as SourceId) : null;
  const selRow = findRow(model, selected);
  const staleMinutes =
    reads.openShifts.status === "ready" ? reads.openShifts.data.staleThresholdMinutes : null;

  if (!reads.audience) return <StaffNotice c={c} />;

  const { tillsOf, openForScope, ready, postedPct, postingStores, showShift } = deriveToday(
    reads,
    name,
  );
  const refreshDisabled = reads.fetching || rate.active;

  const queue = (
    <Queue
      c={c}
      model={model}
      selected={selRow ? selRow.def.id : null}
      staleMinutes={staleMinutes}
    />
  );
  const panel = selRow ? (
    <SelectedPanel
      c={c}
      locale={locale}
      reads={reads}
      row={selRow}
      name={name}
      staleMinutes={staleMinutes}
    />
  ) : null;
  const single = reads.single;
  const side = (
    <SideCards
      c={c}
      locale={locale}
      reads={reads}
      ready={ready}
      postingRow={findRow(model, "posting") !== undefined}
      postingStores={postingStores}
    />
  );
  const lower = single ? (
    <Receipts c={c} state={reads.recent} showPosting={reads.showPosting} />
  ) : (
    <StoresNow
      c={c}
      ctx={reads.ctx}
      readings={reads.readings}
      stores={reads.stores}
      loading={reads.summary.status === "loading"}
      failure={reads.summary.status === "error" ? reads.summary : undefined}
      name={name}
      listed={(id) => names.has(id) || adapter.scope.storeId === id}
      openShifts={reads.openShifts}
      showShift={showShift}
      tills={(id) => tillsOf(id)}
      onPick={(id) => void pickScope(id, names.get(id) || null)}
    />
  );
  const scopeName = scopeLabel(adapter.scope, shellCopy).name;

  return (
    <>
      <PageHead
        c={c}
        scopeLabel={shellCopy.showing}
        scopeName={scopeName}
        stale={stale}
        readAt={readAt}
        reads={reads}
        refreshDisabled={refreshDisabled}
      />
      <div className="d-today-body">
        {stale ? (
          <StaleBanner
            c={c}
            minutes={minutes}
            disabled={refreshDisabled}
            onRefresh={reads.refresh}
          />
        ) : null}
        <Pulse
          c={c}
          locale={locale}
          figures={reads.figures}
          summary={reads.summary}
          tills={tillsOf(reads.session.activeStoreId ?? undefined)}
          openShifts={reads.openShifts}
          postedPct={postedPct}
          openCount={openForScope?.count ?? null}
          openMore={openForScope?.more ?? false}
        />
        <p className="d-caveat">{c.caveat}</p>
        <AskSlot slot={adapter.briefing} label={c.briefingLabel} />
        <Layout panel={panel} queue={queue} side={side} lower={lower} single={single} />
        <EmailChoice c={c} locale={locale} />
      </div>
    </>
  );
}
