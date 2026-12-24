import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useT } from "@/i18n";
import {
  type CountSession,
  type CountVarianceLine,
  approveCountSession,
} from "@/lib/count-session-queries";
import { ErpChangeText } from "@/stock-core/ErpChangeText";
import { ErpRefusalText } from "@/stock-core/ErpRefusalText";
import {
  type Acknowledged,
  buildApproveCommand,
  canApprove,
  erpChangeNotice,
  flagKey,
  isAcknowledged,
  isRefusedLine,
  isStaleLine,
  linesChangingErp,
  needsAcknowledgement,
  pendingAcknowledgements,
  refusalKey,
  tookPart,
} from "@/stock-core/countLogic";
import { inventoryStatusKey } from "@/stock-core/inventoryReadLogic";
import { type AllLines, useAllVarianceLines } from "@/stock-core/useCounts";
import { useState } from "react";
import { useShell } from "../frame/context";
import { fmtQty } from "../quantity";
import { ScrollRegion } from "../table";
import { Panel } from "../today/parts";
import { Button, Check, Pill } from "../ui";
import { ConfirmedStep } from "./CountCommands";
import type { StockCopy } from "./copy";
import { CountReadError, Mono, NameOrRef } from "./countParts";
import type { CountsCopy } from "./countsCopy";
import { Loading } from "./parts";

/**
 * RT-1754 (W2) the variance review of a submitted count, on the classic commands (RT-1425,
 * decisions 831 and 833). Each line is what the server computed (expected when counted, counted,
 * variance, flags, positions), shown as sent and never summed here. A flagged line needs the
 * reviewer's acknowledgement of the exact `lineVersion` seen; Approve waits until every page of
 * lines has loaded and every flagged line is acknowledged, and sends `buildApproveCommand`. A stale
 * line refusal re-reads the lines (a changed line drops its acknowledgement by itself). A refusal
 * (the approver separation, the owner-only exception) reads by its code from the classic catalog.
 * Recount sends chosen products back to capture with a reason, in its own sheet.
 */

interface Controls {
  acked: Acknowledged;
  recount: ReadonlySet<string>;
  onAck: (line: CountVarianceLine, on: boolean) => void;
  onRecount: (productId: string, on: boolean) => void;
}

function LineActions({
  line,
  label,
  controls,
}: Readonly<{ line: CountVarianceLine; label: string; controls: Controls | null }>) {
  const t = useT();
  return (
    <div className="d-count-lineact">
      {controls && needsAcknowledgement(line) ? (
        <Check
          label={t("counts.review.acknowledge")}
          aria-label={t("counts.review.acknowledgeLine", { product: label })}
          checked={isAcknowledged(line, controls.acked)}
          onChange={(e) => controls.onAck(line, e.target.checked)}
        />
      ) : null}
      {!controls && line.acknowledgement ? (
        <Pill kind="ok">{t("counts.review.acknowledged")}</Pill>
      ) : null}
      {isRefusedLine(line) ? <Pill kind="crit">{t("counts.review.cannotPost")}</Pill> : null}
      {controls ? (
        <Check
          label={t("counts.review.recount")}
          aria-label={t("counts.review.recountLine", { product: label })}
          checked={controls.recount.has(line.productId)}
          onChange={(e) => controls.onRecount(line.productId, e.target.checked)}
        />
      ) : null}
    </div>
  );
}

/** What every line needs besides itself: product and place names, and the reviewer's controls. */
interface LineCtx {
  names: ReadonlyMap<string, string>;
  places: ReadonlyMap<string, string>;
  controls: Controls | null;
}

function Positions({
  line,
  places,
}: Readonly<{ line: CountVarianceLine; places: LineCtx["places"] }>) {
  const t = useT();
  return (
    <ul className="d-count-positions">
      {line.observations.map((o) => (
        <li key={`${o.locationId}-${o.inventoryStatus}`}>
          <bdi dir="auto">{places.get(o.locationId) ?? o.locationId}</bdi>
          {` · ${t(inventoryStatusKey(o.inventoryStatus))} · `}
          <Mono value={fmtQty(o.countedQuantity)} />
        </li>
      ))}
    </ul>
  );
}

function LineRow({ line, ctx }: Readonly<{ line: CountVarianceLine; ctx: LineCtx }>) {
  const t = useT();
  const name = ctx.names.get(line.productId);
  return (
    <tr data-testid="count-line">
      <th scope="row">
        <NameOrRef id={line.productId} name={name} />
        <Positions line={line} places={ctx.places} />
      </th>
      <td className="r">
        <Mono value={`${fmtQty(line.expectedQuantity)} ${line.stockingUnit}`} />
      </td>
      <td className="r">
        <Mono value={fmtQty(line.countedQuantity)} />
      </td>
      <td className="r" data-testid="count-variance">
        <Mono value={fmtQty(line.varianceQuantity)} />
      </td>
      <td>
        <div className="d-count-flags">
          {line.flags.length === 0 && !erpChangeNotice(line) ? (
            <span className="d-muted">{t("counts.value.none")}</span>
          ) : null}
          {line.flags.map((f) => (
            <Pill key={f} kind="warn">
              {t(flagKey(f))}
            </Pill>
          ))}
        </div>
        <ErpChangeText
          line={line}
          className="d-count-erp"
          quantity={(value, unit) => <Mono value={`${fmtQty(value)} ${unit}`} />}
        />
        <ErpRefusalText
          line={line}
          className="d-count-refusal"
          code={(value) => <Mono value={value} />}
        />
        {line.refusal ? (
          <p className="d-count-refusal">
            {t(refusalKey(line.refusal.code, ctx.controls !== null))}
          </p>
        ) : null}
      </td>
      <td>
        <LineActions line={line} label={name ?? line.productId} controls={ctx.controls} />
      </td>
    </tr>
  );
}

function LinesTable({
  lines,
  ctx,
}: Readonly<{ lines: readonly CountVarianceLine[]; ctx: LineCtx }>) {
  const t = useT();
  return (
    <ScrollRegion caption={t("counts.review.caption")}>
      <table className="d-table d-count-lines">
        <caption className="d-sr">{t("counts.review.caption")}</caption>
        <thead>
          <tr>
            <th>{t("counts.review.col.product")}</th>
            <th className="r">{t("counts.review.col.expected")}</th>
            <th className="r">{t("counts.review.col.counted")}</th>
            <th className="r">{t("counts.review.col.variance")}</th>
            <th>{t("counts.review.col.flags")}</th>
            <th>{t("counts.review.col.actions")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <LineRow key={l.productId} line={l} ctx={ctx} />
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function ReviewActions({
  c,
  session,
  storeName,
  lines,
  acked,
  recount,
  onRecount,
  onSaved,
}: Readonly<{
  c: CountsCopy;
  session: CountSession;
  storeName: string;
  lines: AllLines;
  acked: Acknowledged;
  recount: ReadonlySet<string>;
  onRecount: () => void;
  onSaved: (text: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const { adapter } = useShell();
  const pending = pendingAcknowledgements(lines.rows, acked).length;
  const ready = canApprove(lines.rows, lines.complete, acked);
  const body = buildApproveCommand(lines.rows, acked);
  const changing = linesChangingErp(lines.rows);
  const confirmBody = c.approveConfirmBody(
    storeName,
    lines.rows.length,
    body.acknowledgements.length,
  );
  const pendingNote = (complete: boolean, n: number): string => {
    // A failed read shows its own error and Retry above; never claim it is still loading.
    if (lines.error || lines.inlineError) return "";
    if (!complete) return t("counts.approve.loadingLines");
    return n === 0 ? c.allReviewed : t("counts.approve.pending", { count: n });
  };
  return (
    <div className="d-count-body d-count-reviewact">
      {tookPart(session, adapter.userId) ? (
        <p className="d-muted" data-testid="count-took-part">
          {t("counts.approve.tookPart")}
        </p>
      ) : null}
      <p className="d-muted" aria-live="polite" data-testid="count-ack-progress">
        {pendingNote(lines.complete, pending)}
      </p>
      <ConfirmedStep
        c={c}
        fingerprint={JSON.stringify(body)}
        waiting={!ready || lines.isFetching}
        onSaved={onSaved}
        // A line changed after review: re-read every line; stale acknowledgements drop themselves.
        onOutcome={(o) => {
          if (isStaleLine(o)) lines.retry();
        }}
        step={{
          action: t("counts.approve.action"),
          failed: t("counts.approve.failed"),
          title: c.approveConfirmTitle,
          body:
            changing > 0
              ? `${confirmBody} ${t("counts.erpChange.lines", { count: changing })}`
              : confirmBody,
          saved: c.approved,
          send: (key) => approveCountSession(session.storeId, session.id, body, key),
        }}
      />
      <div className="d-count-step">
        <Button id="d-count-recount" disabled={recount.size === 0} onClick={onRecount}>
          {recount.size === 0 ? c.recountNone : t("counts.recount.action", { count: recount.size })}
        </Button>
      </div>
    </div>
  );
}

export function CountReview({
  s,
  c,
  session,
  storeName,
  names,
  locationNames,
  recount,
  onRecountChange,
  onRecount,
  onSaved,
}: Readonly<{
  s: StockCopy;
  c: CountsCopy;
  session: CountSession;
  storeName: string;
  names: ReadonlyMap<string, string>;
  locationNames: ReadonlyMap<string, string>;
  /** The products chosen for a recount (held by the page, so the recount sheet can read them). */
  recount: ReadonlySet<string>;
  onRecountChange: (next: ReadonlySet<string>) => void;
  onRecount: () => void;
  onSaved: (text: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const scope = useOverviewSession();
  const lines = useAllVarianceLines({ scope, storeId: session.storeId, sessionId: session.id });
  const [acked, setAcked] = useState<Acknowledged>({});
  const reviewing = session.state === "submitted";
  const skipped = lines.rows.filter(isRefusedLine).length;
  const controls: Controls = {
    acked,
    recount,
    onAck: (line, on) =>
      setAcked((cur) => {
        const { [line.productId]: _drop, ...rest } = cur;
        return on ? { ...cur, [line.productId]: line.lineVersion } : rest;
      }),
    onRecount: (id, on) => {
      const next = new Set(recount);
      if (on) next.add(id);
      else next.delete(id);
      onRecountChange(next);
    },
  };
  const readKeys = {
    failed: "counts.review.loadFailed",
    notFound: "counts.session.notFound",
  } as const;
  let body: React.ReactNode;
  if (lines.isLoading) body = <Loading c={s} height={160} />;
  else if (lines.error) {
    body = (
      <div className="d-stock-pad">
        <CountReadError
          error={lines.error}
          keys={readKeys}
          retry={lines.retry}
          retryLabel={s.retry}
        />
      </div>
    );
  } else if (lines.rows.length === 0) {
    body = <p className="d-muted d-stock-pad">{t("counts.review.empty")}</p>;
  } else {
    body = (
      <>
        <LinesTable
          lines={lines.rows}
          ctx={{ names, places: locationNames, controls: reviewing ? controls : null }}
        />
        {lines.inlineError ? (
          <div className="d-stock-pad">
            <CountReadError
              error={lines.inlineError}
              keys={readKeys}
              retry={lines.retry}
              retryLabel={s.retry}
            />
          </div>
        ) : null}
      </>
    );
  }
  return (
    <Panel id="d-count-variance-h" title={t("counts.review.title")}>
      <div className="d-count-body">
        <p className="d-muted">{t("counts.review.sub")}</p>
        {lines.rows.some((l) => erpChangeNotice(l)) ? (
          <p className="d-muted">{t("counts.erpChange.inFlight")}</p>
        ) : null}
        {lines.complete && skipped > 0 ? (
          <p className="d-count-refusal" data-testid="count-skipped">
            {t("counts.review.skipped", { count: skipped })}
          </p>
        ) : null}
      </div>
      {body}
      {reviewing ? (
        <ReviewActions
          c={c}
          session={session}
          storeName={storeName}
          lines={lines}
          acked={acked}
          recount={recount}
          onRecount={onRecount}
          onSaved={onSaved}
        />
      ) : null}
    </Panel>
  );
}
