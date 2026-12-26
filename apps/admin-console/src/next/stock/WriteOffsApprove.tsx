import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useT } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { inventoryStatusKey } from "@/stock-core/inventoryReadLogic";
import {
  type ApproveRow,
  type ApproveRun,
  useApproveSeveral,
} from "@/stock-core/useApproveSeveral";
import {
  batchShortfalls,
  idsToTick,
  isApproverRole,
  mutualOverlaps,
  notTickable,
  requestPath,
  totalOf,
} from "@/stock-core/writeOffLogic";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Mono } from "../panel/Mono";
import { fmtQty } from "../quantity";
import { Button, ConfirmDialog } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { useKindCopy } from "./requestKindsCopy";
import { Overlaps, ProductName, ValueText } from "./writeOffParts";
import type { WriteOffsCopy } from "./writeOffsCopy";

/**
 * RTV-30 approve several from the waiting list: tick rows, confirm once (with a tick per request
 * that may already be counted), then one call each with every row's result on the page.
 */

/** A request in one line, for a checkbox's name: its products, and what it is when no write-off. */
function productsOf(c: WriteOffsCopy, r: WriteOffRequest): string {
  const products = r.lines
    .map((l) => (l.tenantProductRef ? (l.productName ?? "") : c.noProduct))
    .join(", ");
  return r.kind === "write_off" ? products : `${c.requestKind[r.kind]}, ${products}`;
}

export interface Selection {
  /** Null when the list offers no ticking (another state, or a person who cannot approve). */
  boxOf: ((row: WriteOffRequest, shownInFull: boolean) => React.ReactNode) | null;
  /** Above the list: select all shown, and clear. */
  tools: React.ReactNode;
  /** Below the list, pinned in view: the approve button, and its confirm. */
  bar: React.ReactNode;
  results: React.ReactNode;
}

function RowBox({
  c,
  row,
  why,
  storeName,
  checked,
  disabled,
  onChange,
}: Readonly<{
  c: WriteOffsCopy;
  row: WriteOffRequest;
  why: keyof WriteOffsCopy["notTickable"] | null;
  storeName: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}>) {
  return (
    <label className="d-check d-wo-pick">
      <input
        type="checkbox"
        checked={checked && !why}
        disabled={disabled || Boolean(why)}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={why ? "d-muted" : "d-sr"}>
        {why ? c.notTickable[why] : c.selectRow(storeName, productsOf(c, row))}
      </span>
    </label>
  );
}

/** What may already be counted for one request, with its tick, in that kind's own words. */
function OverlapCheck({
  request,
  storeName,
  repeats,
  checked,
  onChange,
}: Readonly<{
  request: WriteOffRequest;
  storeName: string;
  /** Another selected request may be the same loss. */
  repeats: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>) {
  const c = useKindCopy(request.kind);
  return (
    <fieldset className="d-wo-check">
      <legend>
        <bdi>{storeName}</bdi>: {productsOf(c, request)}
      </legend>
      <Overlaps c={c} request={request} />
      {repeats ? <p className="d-wo-flag">{c.mayRepeat}</p> : null}
      <label className="d-check">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span>{c.tick}</span>
      </label>
    </fieldset>
  );
}

/**
 * RTV-77 what is recorded for each batch position the chosen requests take from, said once, with a
 * warning where they together take more than that.
 */
function BatchFigures({
  c,
  chosen,
  stores,
}: Readonly<{
  c: WriteOffsCopy;
  chosen: WriteOffRequest[];
  stores: ReadonlyMap<string, string>;
}>) {
  const t = useT();
  const short = batchShortfalls(chosen);
  const positions = new Map(
    chosen.flatMap((r) =>
      r.lines
        .filter((l) => l.recordedBatchQuantity != null)
        .map((line) => {
          const at = [
            r.storeId,
            line.trackingIdentityId,
            line.stockLocationId,
            line.inventoryStatus,
          ];
          return [
            at.join("|"),
            { storeId: r.storeId, line, short: short.has(`${r.id}:${line.lineNo}`) },
          ] as const;
        }),
    ),
  );
  if (positions.size === 0) return null;
  return (
    <ul className="d-wo-products">
      {[...positions].map(([key, { storeId, line, short: isShort }]) => (
        <li key={key}>
          <bdi>{stores.get(storeId) ?? c.nameUnknown}</bdi>
          <ProductName c={c} line={line} />
          <Mono value={line.trackingCode ?? ""} />
          <span className="d-muted">{t(inventoryStatusKey(line.inventoryStatus))}</span>
          <span>
            {c.batchRecorded}:{" "}
            <Mono value={`${fmtQty(line.recordedBatchQuantity ?? "0")} ${line.stockingUnit}`} />
          </span>
          {isShort ? <span className="d-wo-flag">{c.batchShort}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function Confirm({
  c,
  chosen,
  stores,
  onCancel,
  onConfirm,
}: Readonly<{
  c: WriteOffsCopy;
  chosen: WriteOffRequest[];
  stores: ReadonlyMap<string, string>;
  onCancel: () => void;
  onConfirm: (ids: ReadonlyMap<string, string[]>) => void;
}>) {
  const mutual = mutualOverlaps(chosen);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const waiting = useRateLimit().active;
  const total = totalOf(chosen);
  // A tick is for the ids it was shown with: a changed list needs a new one.
  const tickOf = (r: WriteOffRequest) => `${r.id}:${idsToTick(r, mutual).join(",")}`;
  const needed = chosen.filter((r) => idsToTick(r, mutual).length > 0);
  return (
    <ConfirmDialog
      title={c.severalTitle(chosen.length)}
      body={
        <div className="d-wo-confirm">
          <p>{c.severalBody}</p>
          <p>
            {c.total}:{" "}
            {total.value ? <ValueText c={c} value={total.value} /> : c.unknownCount(total.unknown)}
          </p>
          <BatchFigures c={c} chosen={chosen} stores={stores} />
          {needed.map((r) => (
            <OverlapCheck
              key={r.id}
              request={r}
              storeName={stores.get(r.storeId) ?? c.nameUnknown}
              repeats={mutual.has(r.id)}
              checked={ticked.has(tickOf(r))}
              onChange={(on) => {
                const next = new Set(ticked);
                if (on) next.add(tickOf(r));
                else next.delete(tickOf(r));
                setTicked(next);
              }}
            />
          ))}
        </div>
      }
      confirmLabel={c.approve}
      cancelLabel={c.cancel}
      confirmDisabled={waiting || needed.some((r) => !ticked.has(tickOf(r)))}
      onConfirm={() => onConfirm(new Map(chosen.map((r) => [r.id, idsToTick(r, mutual)])))}
      onCancel={onCancel}
    />
  );
}

function ResultRow({
  c,
  row,
  run,
  current,
  storeName,
  onRetry,
}: Readonly<{
  c: WriteOffsCopy;
  row: ApproveRow;
  run: ApproveRun;
  current: boolean;
  storeName: string;
  onRetry: () => void;
}>) {
  const pending = current ? c.sending : c.notSent;
  return (
    <li className="d-wo-result">
      <Link className="d-count-rowlink" to={requestPath(row.request.storeId, row.request.id)}>
        <bdi>{storeName}</bdi>
      </Link>
      {row.request.kind === "write_off" ? null : <span>{c.requestKind[row.request.kind]}</span>}
      {row.request.lines.map((l) => (
        <span key={l.lineNo}>
          <ProductName c={c} line={l} /> <Mono value={`${fmtQty(l.quantity)} ${l.stockingUnit}`} />
        </span>
      ))}
      <strong>{row.outcome ? c.outcome[row.outcome] : pending}</strong>
      {row.requestId ? <Mono value={row.requestId} /> : null}
      {row.outcome === "notKnown" && run.phase === "done" ? (
        <Button size="sm" onClick={onRetry}>
          {c.sendAgain}
        </Button>
      ) : null}
    </li>
  );
}

function Results({
  c,
  run,
  stores,
  several,
}: Readonly<{
  c: WriteOffsCopy;
  run: ApproveRun;
  stores: ReadonlyMap<string, string>;
  several: ReturnType<typeof useApproveSeveral>;
}>) {
  const heading = useRef<HTMLHeadingElement>(null);
  const done = run.phase !== "running";
  // At the start (the button that began the run is gone) and again when it ends.
  const starting = run.rows.every((r) => !r.outcome);
  useEffect(() => {
    if (done || starting) heading.current?.focus();
  }, [done, starting]);
  const approved = run.rows.filter((r) => r.outcome === "approved").length;
  const current = run.phase === "running" ? run.rows.findIndex((r) => !r.outcome) : -1;
  return (
    <section className="d-wo-results" aria-labelledby="d-wo-results-h">
      <h3 id="d-wo-results-h" ref={heading} tabIndex={-1}>
        {c.resultsTitle}
      </h3>
      <output className="d-wo-summary">
        {done ? c.summary(approved, run.rows.length) : c.sending}
      </output>
      <ul className="d-wo-products">
        {run.rows.map((row, index) => (
          <ResultRow
            key={row.request.id}
            c={c}
            row={row}
            run={run}
            current={index === current}
            storeName={stores.get(row.request.storeId) ?? c.nameUnknown}
            onRetry={() => several.retry(index)}
          />
        ))}
      </ul>
      {run.phase === "paused" ? (
        <>
          <p className="d-wo-flag">{c.paused(run.wait ?? 0)}</p>
          <Button onClick={several.resume}>{c.resume}</Button>
        </>
      ) : null}
      {done ? (
        <Button onClick={several.close}>{c.closeResults}</Button>
      ) : (
        <Button onClick={several.stop}>{c.stopAfter}</Button>
      )}
    </section>
  );
}

/** A row's place on screen: whether every product of it is shown. */
export type ShownInFull = (row: WriteOffRequest) => boolean;

export function useSelection({
  c,
  tenantId,
  userId,
  rows,
  offered,
  stores,
  shownInFull,
}: Readonly<{
  c: WriteOffsCopy;
  tenantId: string | null;
  userId: string;
  rows: readonly WriteOffRequest[];
  /** The waiting list, read by someone who may approve. */
  offered: boolean;
  stores: ReadonlyMap<string, string>;
  shownInFull: ShownInFull;
}>): Selection {
  const role = useActiveContextValue().context?.active_role_code ?? null;
  const access = useStoreAccess();
  const several = useApproveSeveral(tenantId, userId);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const can = offered && isApproverRole(role);
  const whyNot = (r: WriteOffRequest, full: boolean) =>
    notTickable(r, full, access === "all" && stores.size > 0 && !stores.has(r.storeId));
  const tickable = can ? rows.filter((r) => !whyNot(r, shownInFull(r))) : [];
  // What was ticked and can no longer be is left out, never sent.
  const chosen = tickable.filter((r) => picked.has(r.id));
  const running = several.run?.phase === "running";
  // Everything chosen went away under the open dialog: it must not come back by itself.
  if (asking && chosen.length === 0) setAsking(false);

  function pick(id: string, on: boolean): void {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  }

  const boxOf = can
    ? (row: WriteOffRequest, full: boolean) => (
        <RowBox
          c={c}
          row={row}
          why={whyNot(row, full)}
          storeName={stores.get(row.storeId) ?? c.nameUnknown}
          checked={picked.has(row.id)}
          disabled={running}
          onChange={(on) => pick(row.id, on)}
        />
      )
    : null;

  const tools =
    can && tickable.length > 0 ? (
      <div className="d-wo-tools">
        <Button
          size="sm"
          disabled={running}
          onClick={() => setPicked(new Set(tickable.map((r) => r.id)))}
        >
          {c.selectAll(tickable.length)}
        </Button>
        {chosen.length > 0 ? (
          <Button size="sm" variant="text" disabled={running} onClick={() => setPicked(new Set())}>
            {c.clearSelection}
          </Button>
        ) : null}
      </div>
    ) : null;

  return {
    boxOf,
    tools,
    bar:
      chosen.length > 0 ? (
        <>
          <div className="d-wo-bulk">
            <Button variant="primary" disabled={running} onClick={() => setAsking(true)}>
              {c.approveSelected(chosen.length)}
            </Button>
          </div>
          {asking ? (
            <Confirm
              c={c}
              chosen={chosen}
              stores={stores}
              onCancel={() => setAsking(false)}
              onConfirm={(ids) => {
                setAsking(false);
                setPicked(new Set());
                several.start(chosen.map((r) => ({ request: r, ids: ids.get(r.id) ?? [] })));
              }}
            />
          ) : null}
        </>
      ) : null,
    results: several.run ? (
      <Results c={c} run={several.run} stores={stores} several={several} />
    ) : null,
  };
}
