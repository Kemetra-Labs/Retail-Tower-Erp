import { DateTime, useT } from "@/i18n";
import { POLICY_CURRENCY } from "@/lib/cashPolicyLogic";
import { trimTrailingZeros } from "@/lib/quantity";
import type { WriteOffRequest, WriteOffRequestLine } from "@/lib/write-off-queries";
import type { InventoryError } from "@/stock-core/inventoryRead";
import { inventoryStatusKey } from "@/stock-core/inventoryReadLogic";
import type { WriteOffAnswer } from "@/stock-core/useWriteOffs";
import { isWriteOffLine } from "@/stock-core/writeOffLogic";
import { Mono } from "../panel/Mono";
import { fmtQty } from "../quantity";
import { Button, Pill, type PillKind } from "../ui";
import { ErrorLine } from "./transferParts";
import type { WriteOffsCopy } from "./writeOffsCopy";

/** RTV-30 the pieces the write-off list, detail and dialogs share. */

const PILLS: Readonly<Record<WriteOffRequest["state"], PillKind>> = {
  pending: "warn",
  expired: "unknown",
  recorded: "ok",
  approved: "ok",
  rejected: "crit",
  cancelled: "unknown",
};

export function RequestPill({
  c,
  state,
}: Readonly<{ c: WriteOffsCopy; state: WriteOffRequest["state"] }>): React.JSX.Element {
  return <Pill kind={PILLS[state]}>{c.states[state]}</Pill>;
}

/** An exact decimal as money: trailing zeros dropped, never fewer than two decimals. */
function money(value: string): string {
  const [whole = "0", fraction = ""] = value.split(".");
  return `${whole}.${trimTrailingZeros(fraction).padEnd(2, "0")}`;
}

export function ValueText({
  c,
  value,
}: Readonly<{ c: WriteOffsCopy; value: string | null }>): React.JSX.Element {
  if (value === null) return <span>{c.valueUnknown}</span>;
  return <Mono value={`${money(value)} ${POLICY_CURRENCY}`} />;
}

/** One labelled figure of the request. */
export const Fact = (
  p: Readonly<{ label: string; children: React.ReactNode }>,
): React.JSX.Element => (
  <div className="d-wo-fact">
    <dt>{p.label}</dt>
    <dd>{p.children}</dd>
  </div>
);

/** A person by name, "You" for the reader; never a raw id. */
export function Who({
  c,
  id,
  me,
  names,
}: Readonly<{
  c: WriteOffsCopy;
  id: string | null;
  me: string;
  names: ReadonlyMap<string, string>;
}>): React.JSX.Element {
  if (!id) return <>—</>;
  if (id === me) return <span>{c.you}</span>;
  return <bdi>{names.get(id.toLowerCase()) ?? c.nameUnknown}</bdi>;
}

export function ProductName({
  c,
  line,
}: Readonly<{ c: WriteOffsCopy; line: WriteOffRequestLine }>): React.JSX.Element {
  return <bdi dir="auto">{line.tenantProductRef ? line.productName : c.noProduct}</bdi>;
}

/**
 * One line: what, how much, from which stock, why, when and its value. A return and a short close
 * say why and when once, for the whole request; goods that never arrived have no stock either.
 */
export function LineFacts({
  c,
  line,
  location,
  short,
}: Readonly<{ c: WriteOffsCopy; line: WriteOffRequestLine; location?: string; short?: boolean }>) {
  const t = useT();
  const { kind } = line;
  return (
    <li className="d-wo-line">
      <p className="d-wo-linehead">
        <ProductName c={c} line={line} />
        <Mono value={`${fmtQty(line.quantity)} ${line.stockingUnit}`} />
      </p>
      <dl className="d-stock-meta">
        {kind === "short_close" ? null : (
          <div>
            <dt>{c.status}</dt>
            <dd>{t(inventoryStatusKey(line.inventoryStatus))}</dd>
          </div>
        )}
        {line.trackingCode ? (
          <div>
            <dt>{c.batch}</dt>
            <dd>
              <Mono value={line.trackingCode} />
            </dd>
          </div>
        ) : null}
        {line.recordedBatchQuantity != null ? (
          <div>
            <dt>{c.batchRecorded}</dt>
            <dd>
              <Mono value={`${fmtQty(line.recordedBatchQuantity)} ${line.stockingUnit}`} />
            </dd>
          </div>
        ) : null}
        {location && kind !== "short_close" ? (
          <div>
            <dt>{c.location}</dt>
            <dd>
              <bdi>{location}</bdi>
            </dd>
          </div>
        ) : null}
        {isWriteOffLine(kind) ? (
          <>
            <div>
              <dt>{c.kind}</dt>
              <dd>{c.kinds[kind]}</dd>
            </div>
            <div>
              <dt>{c.reason}</dt>
              <dd>
                <bdi dir="auto">{line.reason}</bdi>
              </dd>
            </div>
            <div>
              <dt>{c.lostAt}</dt>
              <dd>
                <DateTime value={line.occurredAt} />
              </dd>
            </div>
          </>
        ) : null}
        <div>
          <dt>{c.value}</dt>
          <dd>
            <ValueText c={c} value={line.lineValue} />
            {line.unknownValueCause ? ` (${c.unknownValue[line.unknownValueCause]})` : null}
          </dd>
        </div>
      </dl>
      {short ? <p className="d-wo-flag">{c.batchShort}</p> : null}
    </li>
  );
}

/** Other write-offs, moves and counts that may already include this loss. */
export function Overlaps({
  c,
  request,
}: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest }>): React.JSX.Element | null {
  if (request.overlaps.length === 0) return null;
  const list = (
    <ul className="d-wo-overlaps">
      {request.overlaps.map((o) => {
        const line = request.lines.find((l) => l.lineNo === o.lineNo);
        return (
          <li key={`${o.lineNo}-${o.id}`}>
            {line ? <ProductName c={c} line={line} /> : null}: {c.overlapKind[o.kind]}
            {o.quantity ? (
              <>
                {" "}
                <Mono value={fmtQty(o.quantity)} />
              </>
            ) : null}{" "}
            <DateTime value={o.at} />
            {o.committed ? null : ` (${c.overlapWaiting})`}
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      {list}
      {c.overlapNote ? <p className="d-wo-flag">{c.overlapNote}</p> : null}
    </>
  );
}

/** What a refused code means, else the general refusal with the request id. */
function refusalText(c: WriteOffsCopy, code: string | undefined): string {
  return code && Object.hasOwn(c.codes, code) ? (c.codes[code] as string) : c.refused;
}

/** The last answer of a write that did not go through: not known, wait, or why it was refused. */
export function AnswerLine({
  c,
  answer,
  unknown,
}: Readonly<{ c: WriteOffsCopy; answer: WriteOffAnswer | null; unknown?: boolean }>) {
  if (answer?.kind === "wait") return <ErrorLine text={c.wait(answer.retryAfter)} />;
  if (answer?.kind === "refused") {
    const id = answer.requestId ? ` ${answer.requestId}` : "";
    return <ErrorLine text={`${refusalText(c, answer.code)}${id}`} />;
  }
  if (answer?.kind === "notKnown" && answer.tooOld) return <ErrorLine text={c.tooOld} />;
  return answer?.kind === "notKnown" || unknown ? <ErrorLine text={c.notKnown} /> : null;
}

/** A failed read: said so, with the request id, and a retry. Never an empty list or a zero. */
export function ReadFailed({
  c,
  error,
  retry,
}: Readonly<{ c: WriteOffsCopy; error: InventoryError; retry: () => void }>): React.JSX.Element {
  return (
    <div className="d-today-readerr" role="alert">
      <span>
        {c.loadFailed}
        {error.requestId ? (
          <>
            {" "}
            <Mono value={error.requestId} />
          </>
        ) : null}
      </span>
      <Button size="sm" onClick={retry}>
        {c.retry}
      </Button>
    </div>
  );
}
