import type { OpenShiftsToday } from "@/attention/todayPanels";
import type { PanelState } from "@/attention/usePanelQuery";
import type { TodayCopy } from "./copy";
import type { StoreFigures } from "./figures";
import { fmtAmount, fmtInt } from "./format";
import { Panel, PanelSkeleton, ReadError } from "./parts";
import {
  type Ctx,
  type DotTone,
  type Readings,
  type StoreTypes,
  dotTone,
  typesForStore,
} from "./queue";
import type { TillStats } from "./tills";

/**
 * RT-1721 Stores now (several stores in scope): one row per store from the sales summary, whole row
 * is the target (selects the store: the scope changes through the shell, with Undo). "Issue types"
 * is the number of Needs-you rows that name the store, not a sum of records, and a visible note says
 * so. "N+" when a contributing read failed or was partial; "None" only when every read succeeded;
 * a dash when nothing is known. The Shift column exists only where the open-shifts gate passes.
 */
interface StoresProps {
  c: TodayCopy;
  ctx: Ctx;
  readings: Readings;
  stores: StoreFigures[];
  loading: boolean;
  /** The summary read failed: say so in place of an empty table. */
  failure?: { requestId?: string; retry: () => void };
  name: (id: string) => string;
  /** RT-1810 R1: the store list names this store (a removed or unknown store is never green). */
  listed: (id: string) => boolean;
  openShifts: PanelState<OpenShiftsToday>;
  showShift: boolean;
  tills: (storeId: string) => TillStats | null;
  onPick: (id: string) => void;
}

function TypesPill({ c, types }: Readonly<{ c: TodayCopy; types: StoreTypes }>): React.JSX.Element {
  if (types.n > 0 && types.top) {
    const kind = types.top === "info" ? "unknown" : types.top;
    return <span className={`d-pill d-pill--${kind}`}>{c.typesN(types.n, types.unsure)}</span>;
  }
  return types.unsure ? (
    <span className="d-muted" title={c.couldNot} aria-label={c.couldNot}>
      {c.noFigure}
    </span>
  ) : (
    <span className="d-muted">{c.none}</span>
  );
}

function dotClass(tone: DotTone): string {
  return tone === "ok" ? "d-dot" : `d-dot d-dot--${tone}`;
}

function shiftText(c: TodayCopy, state: PanelState<OpenShiftsToday>, id: string): string {
  if (state.status !== "ready") return c.noFigure;
  const row = state.data.stores.find((s) => s.storeId === id);
  // A truncated summary gives lower bounds, and a store it left out is unknown, never "none open".
  if (state.data.truncated) return row ? `${c.open(row.open)}+` : c.noFigure;
  return row ? c.open(row.open) : c.noneOpen;
}

function Lines({
  items,
}: Readonly<{ items: { key: string; node: React.ReactNode }[] }>): React.JSX.Element {
  return (
    <>
      {items.map((i) => (
        <div key={i.key} className="d-num m">
          {i.node}
        </div>
      ))}
    </>
  );
}

function Money({ c, s }: Readonly<{ c: TodayCopy; s: StoreFigures }>): React.JSX.Element {
  if (s.lines.length === 0) return <span className="d-num m">{c.noFigure}</span>;
  return (
    <Lines
      items={s.lines.map((l) => ({
        key: l.code,
        node: (
          <>
            {fmtAmount(l.total)} <span className="d-cur">{c.currency(l.code)}</span>
          </>
        ),
      }))}
    />
  );
}

function RefCell({ c, s }: Readonly<{ c: TodayCopy; s: StoreFigures }>): React.JSX.Element {
  if (s.lines.every((l) => l.reference === null)) {
    return <span className="d-num m">{c.noFigure}</span>;
  }
  // One line per currency, in the same order as the Sales column, so a missing reference keeps its place.
  return (
    <Lines
      items={s.lines.map((l) => ({
        key: l.code,
        node: l.reference === null ? c.noFigure : fmtAmount(l.reference),
      }))}
    />
  );
}

function tillsText(t: TillStats | null, c: TodayCopy): string {
  return t ? `${t.online}/${t.total}${t.more ? "+" : ""}` : c.noFigure;
}

function notReadyNode(p: Readonly<StoresProps>): React.JSX.Element | null {
  if (p.loading) return <PanelSkeleton height={140} label={p.c.loadingRows} />;
  if (!p.failure) return null;
  return <ReadError c={p.c} requestId={p.failure.requestId} retry={p.failure.retry} />;
}

export function StoresNow(p: Readonly<StoresProps>): React.JSX.Element {
  const notReady = notReadyNode(p);
  const { c, ctx, readings, stores, name, openShifts, showShift, tills, onPick } = p;
  const typesOf = (id: string): StoreTypes => typesForStore(id, ctx, readings);
  return (
    <Panel id="d-today-stores" title={c.storesNow} aside={c.selectStore}>
      {notReady ? (
        notReady
      ) : (
        <>
          <div
            className="d-tablewrap d-today-stores-table"
            style={{ border: 0, borderRadius: 0, borderBlockStart: "1px solid var(--d-line)" }}
          >
            <table className="d-table">
              <thead>
                <tr>
                  <th scope="col">{c.storeCol}</th>
                  <th scope="col" className="r">
                    {c.salesCol("")}
                  </th>
                  <th scope="col" className="r">
                    {c.receipts}
                  </th>
                  <th scope="col" className="r d-today-xl">
                    {c.lastWeekdayFull("")}
                  </th>
                  {showShift ? <th scope="col">{c.shiftCol}</th> : null}
                  <th scope="col" className="r">
                    {c.tillsCol}
                  </th>
                  <th scope="col" className="r">
                    {c.issueTypes}
                  </th>
                </tr>
              </thead>
              <tbody>
                {stores.map((s) => {
                  const types = typesOf(s.storeRef);
                  const t = tills(s.storeRef);
                  return (
                    <tr key={s.storeRef} className="d-today-trow">
                      <td>
                        <span className="d-today-sname">
                          <span className={dotClass(dotTone(types, p.listed(s.storeRef)))} />
                          <button
                            type="button"
                            className="d-today-storebtn em"
                            onClick={() => onPick(s.storeRef)}
                          >
                            {name(s.storeRef)}
                          </button>
                        </span>
                      </td>
                      <td className="r">
                        <Money c={c} s={s} />
                      </td>
                      <td className="r">
                        <span className="d-num m">
                          {s.receipts === null ? c.noFigure : fmtInt(s.receipts)}
                        </span>
                      </td>
                      <td className="r d-today-xl">
                        <RefCell c={c} s={s} />
                      </td>
                      {showShift ? <td>{shiftText(c, openShifts, s.storeRef)}</td> : null}
                      <td className="r">
                        <span className={`d-num ${t && t.silent > 0 ? "d-crit" : ""}`}>
                          {tillsText(t, c)}
                        </span>
                      </td>
                      <td className="r">
                        <TypesPill c={c} types={types} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ul
            className="d-today-stores-list"
            style={{ borderBlockStart: "1px solid var(--d-line)" }}
          >
            {stores.map((s) => {
              const types = typesOf(s.storeRef);
              const t = tills(s.storeRef);
              return (
                <li key={s.storeRef}>
                  <button
                    type="button"
                    className="d-today-store"
                    onClick={() => onPick(s.storeRef)}
                  >
                    <span className={dotClass(dotTone(types, p.listed(s.storeRef)))} />
                    <span>
                      <span className="nm">{name(s.storeRef)}</span>
                      <span className="sub">
                        <span className="d-num">
                          {s.receipts === null ? c.noFigure : fmtInt(s.receipts)}
                        </span>{" "}
                        {c.receiptsWord} · <span className="d-num">{tillsText(t, c)}</span>{" "}
                        {c.tillsWord}
                      </span>
                    </span>
                    <span className="v">
                      <Money c={c} s={s} />
                      <span>
                        <TypesPill c={c} types={types} />
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="d-today-foot">
            <strong>{c.issueTypes}.</strong> {c.issueTypesNote}
          </p>
        </>
      )}
    </Panel>
  );
}
