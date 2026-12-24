import { useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { Ic } from "../icons";
import { Skeleton } from "../ui";
import { type TodayCopy, rowCopyOf } from "./copy";
import { fmtInt } from "./format";
import { Panel, Sev } from "./parts";
import type { QueueModel, QueueRow, SourceId, Tier } from "./queue";

/**
 * RT-1721 Needs you: tiered rows (Act now, Decide today, Worth a look). The whole row is the target
 * (the title link stretches over it) and opens the record panel; there is no per-row button. A
 * failed read keeps its row in its tier as "Could not check this", with its request id and a retry.
 * Arrow keys move through the rows; Esc in the panel returns focus to the row (RecordPanel).
 */
interface QueueProps {
  c: TodayCopy;
  model: QueueModel;
  selected: SourceId | null;
  staleMinutes: number | null;
}

export const rowLinkId = (id: SourceId): string => `d-today-link-${id}`;

function CountCell({ c, row }: Readonly<{ c: TodayCopy; row: QueueRow }>): React.JSX.Element {
  if (row.n === undefined) {
    return (
      <span className="n">
        <b>{c.noFigure}</b>
      </span>
    );
  }
  return (
    <span className="n">
      <b className="d-num">
        {fmtInt(row.n)}
        {row.plus ? "+" : ""}
      </b>
      <small>{c.unit(row.unit, row.plus ? 3 : row.n)}</small>
    </span>
  );
}

function SelectLink({
  id,
  children,
  selected,
}: Readonly<{ id: SourceId; children: React.ReactNode; selected: boolean }>): React.JSX.Element {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  if (selected) next.delete("sel");
  else next.set("sel", id);
  const search = next.toString();
  return (
    <Link
      id={rowLinkId(id)}
      className="t"
      to={{ search: search ? `?${search}` : "" }}
      aria-current={selected ? "true" : undefined}
      replace
    >
      {children}
    </Link>
  );
}

function Row({
  c,
  row,
  kind,
  selected,
  staleMinutes,
}: Readonly<{
  c: TodayCopy;
  row: QueueRow;
  kind: "lead" | "row" | "dim";
  selected: boolean;
  staleMinutes: number | null;
}>): React.JSX.Element {
  const { def } = row;
  const copy = rowCopyOf(c, row, staleMinutes);
  if (row.state === "error") {
    return (
      <li className="d-today-row d-today-row--err">
        <Sev tier="warn" small />
        <div>
          <span className="t">{copy.title}</span>
          <div className="w">
            {c.couldNot}.
            {row.requestId ? (
              <>
                {" "}
                {c.requestId}: <bdi className="d-mono">{row.requestId}</bdi>
              </>
            ) : null}
          </div>
        </div>
        <span className="n">
          <b>{c.noFigure}</b>
        </span>
        <span className="act">
          <button type="button" className="d-btn d-btn--sm" onClick={row.retry}>
            {c.retry}
          </button>
        </span>
      </li>
    );
  }
  const cls = [
    "d-today-row",
    kind === "lead" && "d-today-row--lead",
    kind === "dim" && "d-today-row--dim",
  ];
  return (
    <li className={cls.filter(Boolean).join(" ")} data-sel={selected ? "" : undefined}>
      <Sev tier={row.tier} small={kind !== "lead"} soft={kind === "lead" && row.tier === "crit"} />
      <div>
        <SelectLink id={def.id} selected={selected}>
          {copy.title}
        </SelectLink>
        <div className="w">
          {copy.why}
          {row.signal ? <span className="wp">{c.wholeBusiness}</span> : null}
          {row.waiting
            ? c.waitingNote(row.waiting).map((note) => (
                <span key={note} className="wp">
                  {note}
                </span>
              ))
            : null}
          {def.period === "now" ? null : <span className="wp">{c.period[def.period]}</span>}
        </div>
        {kind === "dim" ? (
          <div className="who">
            {c.whoLabel}: {copy.who}
          </div>
        ) : null}
      </div>
      <CountCell c={c} row={row} />
      <span className="go" aria-hidden="true">
        <Ic name="arrow" size="sm" flip />
      </span>
    </li>
  );
}

/** Rows that read, "+" when one failed; nothing read at all is unknown (a dash), never "0+". */
function chipText(c: TodayCopy, n: number, plus: boolean): string {
  if (plus && n === 0) return c.noFigure;
  return `${n}${plus ? "+" : ""}`;
}

function TierHead({
  c,
  tier,
  n,
  plus,
}: Readonly<{ c: TodayCopy; tier: Tier; n: number; plus: boolean }>) {
  return (
    <div className={`d-today-tier d-today-tier--${tier}`}>
      <Ic name={tier === "crit" ? "stop" : tier === "warn" ? "alert" : "info"} size="sm" />
      <span>{c.tier[tier]}</span>
      <span aria-hidden="true">·</span>
      <span className="d-num">{chipText(c, n, plus)}</span>
    </div>
  );
}

function LoadingRows({ c }: Readonly<{ c: TodayCopy }>): React.JSX.Element {
  return (
    <div className="d-today-queue" aria-busy="true" aria-label={c.loadingRows}>
      {[46, 38, 52, 34].map((w) => (
        <div key={w} className="d-today-row" aria-hidden="true">
          <Skeleton style={{ inlineSize: 36, blockSize: 36, borderRadius: 10 }} />
          <div style={{ display: "grid", gap: 8 }}>
            <Skeleton style={{ inlineSize: `${w}%`, blockSize: 16 }} />
            <Skeleton style={{ inlineSize: `${w + 24}%`, blockSize: 12 }} />
          </div>
          <Skeleton style={{ inlineSize: 40, blockSize: 28 }} />
          <span />
        </div>
      ))}
    </div>
  );
}

function tierSummary(c: TodayCopy, model: QueueModel): React.ReactNode {
  if (model.loading || model.tiers.length === 0) return null;
  return (
    <span className="d-sum">
      {model.tiers.map((g) => (
        <span key={g.tier}>
          <Sev tier={g.tier} />
          <span className="d-num">{chipText(c, g.chip.n, g.chip.plus)}</span> {c.tierSum[g.tier]}
        </span>
      ))}
    </span>
  );
}

function moveFocus(e: React.KeyboardEvent<HTMLElement>, root: HTMLElement | null): void {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const links = Array.from(root?.querySelectorAll<HTMLElement>("a.t") ?? []);
  const i = links.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  links[e.key === "ArrowDown" ? Math.min(links.length - 1, i + 1) : Math.max(0, i - 1)]?.focus();
}

export function Queue({
  c,
  model,
  selected,
  staleMinutes,
}: Readonly<QueueProps>): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  let first = true;
  return (
    <Panel id="d-today-needs" title={c.needs} aside={tierSummary(c, model)}>
      {model.loading ? (
        <LoadingRows c={c} />
      ) : model.nothingForRole ? (
        <div className="d-today-empty">
          <div className="d-empty">
            <h3>{c.nothingForRole}</h3>
            <p>{c.nothingForRoleBody}</p>
          </div>
        </div>
      ) : model.allClear ? (
        <div className="d-today-empty">
          <div className="d-empty">
            <h3>{c.allClear}</h3>
            <p>{c.allClearBody}</p>
          </div>
        </div>
      ) : (
        <div ref={ref} onKeyDown={(e) => moveFocus(e, ref.current)}>
          <div className="d-today-queue">
            {model.tiers.map((g) => (
              <div key={g.tier} className="d-today-group">
                <TierHead c={c} tier={g.tier} n={g.chip.n} plus={g.chip.plus} />
                <ul>
                  {g.rows.map((row) => {
                    const kind = first && row.state === "row" ? "lead" : "row";
                    if (row.state === "row") first = false;
                    return (
                      <Row
                        key={row.def.id}
                        c={c}
                        row={row}
                        kind={kind}
                        selected={selected === row.def.id}
                        staleMinutes={staleMinutes}
                      />
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
          {model.others.length > 0 ? (
            <details className="d-today-others">
              <summary>
                {c.others} · <span className="d-num">{model.others.length}</span>
                <span className="d-muted"> {c.viewOnly}</span>
              </summary>
              <ul>
                {model.others.map((row) => (
                  <Row
                    key={row.def.id}
                    c={c}
                    row={row}
                    kind="dim"
                    selected={selected === row.def.id}
                    staleMinutes={staleMinutes}
                  />
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}
      {model.stockJudged && !model.loading ? <p className="d-today-foot">{c.stockNote}</p> : null}
    </Panel>
  );
}
