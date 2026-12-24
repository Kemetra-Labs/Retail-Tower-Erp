import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { DateTime } from "@/i18n";
import { usePeopleNames } from "@/lib/usePeopleNames";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { useStockLocations } from "@/stock-core/inventoryRead";
import { useLineStocks } from "@/stock-core/useLineStocks";
import { useWriteOff, useWriteOffDecisions } from "@/stock-core/useWriteOffs";
import {
  type Actions,
  WRITE_OFF_PATH,
  actionsOf,
  daysBetween,
  isApproverRole,
  onePersonWay,
} from "@/stock-core/writeOffLogic";
import { useEffect, useRef } from "react";
import { useState } from "react";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { allowedLink } from "../links";
import { Mono } from "../panel/Mono";
import { pushedPanelState } from "../panel/usePanel";
import { fmtQty } from "../quantity";
import { Button } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { useStoreNames } from "./Transfers";
import { type DecisionKind, WriteOffDecide } from "./WriteOffDecide";
import type { StockCopy } from "./copy";
import { Loading, Unavailable } from "./parts";
import { ErrorLine } from "./transferParts";
import {
  LineFacts,
  Overlaps,
  ProductName,
  ReadFailed,
  RequestPill,
  ValueText,
  Who,
} from "./writeOffParts";
import { type WriteOffsCopy, useWriteOffsCopy } from "./writeOffsCopy";
import "./writeoffs.css";

/**
 * RTV-30 one write-off request: what left (or would leave) the stock, why it waits, and what this
 * person can do about it. Who may approve is the server's answer; a failed on-hand read says so and
 * is never shown as zero.
 */
const HEADING = "d-wo-status";

const STATE_LINES: Record<WriteOffRequest["state"], keyof WriteOffsCopy> = {
  pending: "notChanged",
  expired: "expired",
  recorded: "takenOff",
  approved: "approved",
  rejected: "rejected",
  cancelled: "cancelled",
};

/** On hand per product: only a read that has finished counts, so an old figure is never shown. */
function OnHandNow({
  c,
  request,
}: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest }>): React.JSX.Element | null {
  const scope = useOverviewSession();
  const ids = request.lines.flatMap((l) => (l.tenantProductRef ? [l.tenantProductRef] : []));
  const stocks = useLineStocks(scope, request.storeId, ids);
  if (ids.length === 0) return null;
  const names = new Map(request.lines.map((l) => [l.tenantProductRef, l]));
  return (
    <section aria-label={c.onHandAtStore}>
      <h3>{c.onHandAtStore}</h3>
      <ul className="d-wo-products">
        {[...stocks].map(([id, stock]) => {
          const line = names.get(id);
          let figure = <span className="d-muted">{c.stockLoading}</span>;
          if (!stock.fetching && stock.failed) {
            figure = (
              <>
                <ErrorLine text={c.onHandFailed} />
                <Button size="sm" onClick={stock.retry}>
                  {c.retry}
                </Button>
              </>
            );
          } else if (!stock.fetching && stock.onHand) {
            figure = (
              <Mono value={`${fmtQty(stock.onHand.quantity)} ${stock.onHand.stockingUnit ?? ""}`} />
            );
          }
          return (
            <li key={id}>
              {line ? <ProductName c={c} line={line} /> : null} {figure}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Nobody else can approve: the ways a one-person shop has. */
function OnePersonShop({
  c,
  request,
  owner,
}: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest; owner: boolean }>) {
  const { adapter } = useShell();
  const way = onePersonWay(request);
  const team = allowedLink("/next/network/team", adapter.allowedPaths);
  return (
    <div className="d-wo-flag">
      <p>{c.nobodyElse}</p>
      <p>
        {c.addPerson} {team ? <Link to={team}>{c.addApprover}</Link> : null}
      </p>
      {way === "person" ? null : (
        <>
          <p>
            {way === "limit" ? c.higherOrNone : c.onlyNone}{" "}
            {owner ? <Link to="/next/org/write-offs">{c.changeLimit}</Link> : null}
          </p>
          <p>{c.notReleased}</p>
        </>
      )}
    </div>
  );
}

/** Why a waiting request has no Approve button, and what blocks it. */
function WaitingWhy({
  c,
  request,
  own,
  role,
}: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest; own: boolean; role: string | null }>) {
  const causes = [...new Set(request.blocks.map((b) => b.cause))];
  const alone = own && !request.someoneElseCanApprove;
  return (
    <>
      {request.callerRefusal ? <p>{c.refusal[request.callerRefusal]}</p> : null}
      {alone ? <OnePersonShop c={c} request={request} owner={role === "owner"} /> : null}
      {causes.length > 0 ? (
        <div className="d-wo-flag">
          <p>{c.blocked}</p>
          {causes.map((cause) => (
            <p key={cause}>{c.block[cause]}</p>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** One labelled figure of the request. */
const Fact = (p: Readonly<{ label: string; children: React.ReactNode }>): React.JSX.Element => (
  <div className="d-wo-fact">
    <dt>{p.label}</dt>
    <dd>{p.children}</dd>
  </div>
);

function Facts({
  c,
  request,
  storeName,
}: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest; storeName: string }>) {
  const me = useShell().adapter.userId ?? "";
  const names = usePeopleNames([request.createdBy, request.decidedBy]);
  const person = (id: string) => <Who c={c} id={id} me={me} names={names} />;
  return (
    <>
      <dl className="d-stock-meta">
        <Fact label={c.store}>
          <bdi>{storeName}</bdi>
        </Fact>
        <Fact label={c.recordedBy}>{person(request.createdBy)}</Fact>
        <Fact label={c.recordedAt}>
          <DateTime value={request.createdAt} />
        </Fact>
        <Fact label={c.value}>
          <ValueText c={c} value={request.totalValue} />
        </Fact>
        {request.approvalCause ? (
          <Fact label={c.causeLabel}>{c.cause[request.approvalCause]}</Fact>
        ) : null}
        {request.note ? (
          <Fact label={c.note}>
            <bdi>{request.note}</bdi>
          </Fact>
        ) : null}
        {request.decidedBy ? <Fact label={c.decidedBy}>{person(request.decidedBy)}</Fact> : null}
        {request.decidedAt ? (
          <Fact label={c.decidedAt}>
            <DateTime value={request.decidedAt} />
          </Fact>
        ) : null}
        {request.decisionReason ? (
          <Fact label={c.decisionReason}>
            <bdi>{request.decisionReason}</bdi>
          </Fact>
        ) : null}
      </dl>
      {request.approvalCause === "over_limit" ? <p className="d-muted">{c.overLimitHint}</p> : null}
    </>
  );
}

function Lines({ c, request }: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest }>) {
  const scope = useOverviewSession();
  const locations = useStockLocations({ scope, storeId: request.storeId });
  const nameOf = (id: string) => {
    const found = locations.data?.items.find((l) => l.id === id);
    if (!found) return locations.data ? c.nameUnknown : undefined;
    return found.kind === "primary" ? c.primaryLocation : found.name;
  };
  return (
    <ul className="d-wo-lines">
      {request.lines.map((line) => (
        <LineFacts key={line.lineNo} c={c} line={line} location={nameOf(line.stockLocationId)} />
      ))}
    </ul>
  );
}

/** The buttons this person has on this request; the forms open over the page. */
function Buttons({
  c,
  actions,
  request,
  onDecide,
}: Readonly<{
  c: WriteOffsCopy;
  actions: Actions;
  request: WriteOffRequest;
  onDecide: (kind: DecisionKind) => void;
}>) {
  const source = `${request.storeId}:${request.id}`;
  const again = (param: "replaces" | "copy") =>
    `${WRITE_OFF_PATH}?panel=writeoff-new&${param}=${source}`;
  return (
    <div className="d-wo-actions">
      {actions.approve ? (
        <Button variant="primary" onClick={() => onDecide("approve")}>
          {c.approve}
        </Button>
      ) : null}
      {actions.reject ? <Button onClick={() => onDecide("reject")}>{c.reject}</Button> : null}
      {actions.cancel ? (
        <Button onClick={() => onDecide("cancel")}>
          {actions.cancel === "close" ? c.closeRequest : c.cancelRequest}
        </Button>
      ) : null}
      {actions.sendAgain ? (
        <Link className="d-btn" to={again("replaces")} state={pushedPanelState}>
          {c.sendAgain}
        </Link>
      ) : null}
      {actions.recordAgain ? (
        <Link className="d-btn" to={again("copy")} state={pushedPanelState}>
          {c.recordAgain}
        </Link>
      ) : null}
    </div>
  );
}

function Request({
  c,
  request,
}: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest }>): React.JSX.Element {
  const scope = useOverviewSession();
  const { adapter } = useShell();
  const role = useActiveContextValue().context?.active_role_code ?? null;
  const access = useStoreAccess();
  const stores = adapter.useStores();
  const storeNames = useStoreNames(scope.tenantId);
  const writes = useWriteOffDecisions(scope.tenantId, {
    storeId: request.storeId,
    requestId: request.id,
  });
  const [asked, setAsked] = useState<DecisionKind | null>(null);
  // Only a complete list of every store can say a store is gone.
  const deleted =
    access === "all" &&
    !adapter.scope.storeId &&
    stores.state === "ready" &&
    !stores.rows.some((s) => s.id === request.storeId);
  const me = adapter.userId ?? "";
  const caller = { userId: me, role };
  const actions = actionsOf(request, caller, deleted);
  const storeName = storeNames.get(request.storeId) ?? c.nameUnknown;
  const own = request.createdBy === me;

  // A decision moves focus to what it did.
  const heading = useRef<HTMLHeadingElement>(null);
  const seen = useRef(request.state);
  useEffect(() => {
    if (seen.current === request.state) return;
    seen.current = request.state;
    heading.current?.focus();
  }, [request.state]);

  return (
    <section className="d-panel d-wo-view" aria-labelledby={HEADING}>
      <div className="d-panel__h">
        <h2 id={HEADING} ref={heading} tabIndex={-1}>
          {c[STATE_LINES[request.state]] as string}
        </h2>
        <span className="m">
          <RequestPill c={c} state={request.state} />
        </span>
      </div>
      <div className="d-wo-body">
        {isApproverRole(role) ? null : <p className="d-muted">{c.staff}</p>}
        {deleted ? <p className="d-wo-flag">{c.storeDeleted}</p> : null}
        {request.state === "pending" ? (
          <WaitingWhy c={c} request={request} own={own} role={role} />
        ) : null}
        {request.state === "pending" && request.expiresAt ? (
          <p className="d-muted">
            {c.expiresIn(daysBetween(Date.now(), new Date(request.expiresAt).getTime()))}
          </p>
        ) : null}
        <Facts c={c} request={request} storeName={storeName} />
        <Lines c={c} request={request} />
        {request.overlaps.length > 0 ? (
          <>
            <h3>{c.overlaps}</h3>
            <Overlaps c={c} request={request} />
          </>
        ) : null}
        {request.state === "recorded" ||
        request.state === "approved" ||
        request.state === "pending" ? (
          <OnHandNow c={c} request={request} />
        ) : null}
        <WriteOffDecide
          c={c}
          request={request}
          writes={writes}
          asked={asked}
          onClose={() => setAsked(null)}
        />
        <Buttons c={c} actions={actions} request={request} onDecide={setAsked} />
      </div>
    </section>
  );
}

export function WriteOffView({
  s,
  storeId,
  requestId,
}: Readonly<{ s: StockCopy; storeId: string; requestId: string }>): React.JSX.Element {
  const c = useWriteOffsCopy();
  const scope = useOverviewSession();
  const read = useWriteOff(scope, { storeId, requestId });
  const back = (
    <Link className="d-btn d-btn--text" to={WRITE_OFF_PATH}>
      {c.back}
    </Link>
  );
  if (read.error?.kind === "not-found") {
    return (
      <>
        <Unavailable title={c.notAvailableTitle} body={c.notAvailable} />
        {back}
      </>
    );
  }
  if (read.error) {
    return (
      <section className="d-panel d-stock-pad">
        <ReadFailed c={c} error={read.error} retry={read.retry} />
      </section>
    );
  }
  if (!read.data) return <Loading c={s} height={200} />;
  return (
    <>
      {back}
      {read.inlineError ? <ReadFailed c={c} error={read.inlineError} retry={read.retry} /> : null}
      <Request key={read.data.id} c={c} request={read.data} />
    </>
  );
}
