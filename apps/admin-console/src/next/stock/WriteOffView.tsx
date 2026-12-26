import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { DateTime } from "@/i18n";
import { usePeopleNames } from "@/lib/usePeopleNames";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { useStockLocations } from "@/stock-core/inventoryRead";
import { isHiddenSection } from "@/stock-core/inventoryReadLogic";
import { useLineStocks } from "@/stock-core/useLineStocks";
import { useWriteOff, useWriteOffDecisions } from "@/stock-core/useWriteOffs";
import {
  type Actions,
  WRITE_OFF_PATH,
  actionsOf,
  batchShortfalls,
  daysBetween,
  hasUncopiable,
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
import { RequestKindFacts, peopleOf } from "./RequestKindFacts";
import { useStoreNames } from "./Transfers";
import { type DecisionKind, WriteOffDecide } from "./WriteOffDecide";
import type { StockCopy } from "./copy";
import { Loading, Unavailable } from "./parts";
import { useKindCopy } from "./requestKindsCopy";
import { ErrorLine } from "./transferParts";
import {
  Fact,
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
  role,
}: Readonly<{ c: WriteOffsCopy; request: WriteOffRequest; role: string | null }>) {
  const owner = role === "owner";
  const { adapter } = useShell();
  const way = onePersonWay(request, role);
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
  // Whoever dispatched the goods is told the same, though the request is not theirs to record again.
  const stuck = request.callerRefusal === "dispatched_transfer" && !request.someoneElseCanApprove;
  return (
    <>
      {request.callerRefusal ? <p>{c.refusal[request.callerRefusal]}</p> : null}
      {alone ? <OnePersonShop c={c} request={request} role={role} /> : null}
      {stuck ? <p className="d-wo-flag">{c.nobodyElse}</p> : null}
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

function Facts({
  c,
  request,
  storeName,
  stores,
}: Readonly<{
  c: WriteOffsCopy;
  request: WriteOffRequest;
  storeName: string;
  stores: ReadonlyMap<string, string>;
}>) {
  const me = useShell().adapter.userId ?? "";
  const names = usePeopleNames([request.createdBy, request.decidedBy, ...peopleOf(request)]);
  const person = (id: string) => <Who c={c} id={id} me={me} names={names} />;
  return (
    <>
      <dl className="d-stock-meta">
        <Fact label={c.request}>{c.requestKind[request.kind]}</Fact>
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
      <RequestKindFacts c={c} request={request} me={me} people={names} stores={stores} />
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
  // A deleted store, or another one than the active store, answers "not found": nothing to retry.
  const failure = locations.error ?? locations.inlineError;
  const failed = failure && !isHiddenSection(failure.kind) ? failure : undefined;
  const short = batchShortfalls([request]);
  return (
    <>
      {failed ? <ReadFailed c={c} error={failed} retry={locations.retry} /> : null}
      <ul className="d-wo-lines">
        {request.lines.map((line) => (
          <LineFacts
            key={line.lineNo}
            c={c}
            line={line}
            location={nameOf(line.stockLocationId)}
            short={short.has(`${request.id}:${line.lineNo}`)}
          />
        ))}
      </ul>
    </>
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

/** Only the tenant's whole store list, read by someone who sees every store, says one is gone. */
const isStoreGone = (
  access: ReturnType<typeof useStoreAccess>,
  names: ReadonlyMap<string, string>,
  storeId: string,
): boolean => access === "all" && names.size > 0 && !names.has(storeId);

/** A decision moves focus to what it did. */
function useFocusOnStateChange(state: WriteOffRequest["state"]) {
  const heading = useRef<HTMLHeadingElement>(null);
  const seen = useRef(state);
  useEffect(() => {
    if (seen.current === state) return;
    seen.current = state;
    heading.current?.focus();
  }, [state]);
  return heading;
}

/** Why the recorder is not offered to record an old request again, when that is the reason. */
function whyNoCopy(
  c: WriteOffsCopy,
  request: WriteOffRequest,
  activeStoreId: string | null,
  storeName: string,
): string | null {
  if (!["expired", "rejected", "cancelled"].includes(request.state)) return null;
  if (hasUncopiable(request)) return c.cannotCopy;
  return activeStoreId && activeStoreId !== request.storeId ? c.otherStore(storeName) : null;
}

/** What is on hand now helps to judge a request about goods in the store, until it is given up. */
const showsOnHand = (request: WriteOffRequest): boolean =>
  request.kind !== "transfer_short_close" &&
  (request.state === "recorded" || request.state === "approved" || request.state === "pending");

function Request({ request }: Readonly<{ request: WriteOffRequest }>): React.JSX.Element {
  const c = useKindCopy(request.kind);
  const scope = useOverviewSession();
  const { adapter } = useShell();
  const role = useActiveContextValue().context?.active_role_code ?? null;
  const access = useStoreAccess();
  const storeNames = useStoreNames(scope.tenantId);
  const writes = useWriteOffDecisions(scope.tenantId, adapter.userId ?? "", {
    storeId: request.storeId,
    requestId: request.id,
  });
  const [asked, setAsked] = useState<DecisionKind | null>(null);
  const deleted = isStoreGone(access, storeNames, request.storeId);
  const me = adapter.userId ?? "";
  const caller = { userId: me, role };
  const actions = actionsOf(request, caller, deleted, adapter.scope.storeId);
  const storeName = storeNames.get(request.storeId) ?? c.nameUnknown;
  const own = request.createdBy === me;
  const noCopy = own && !deleted ? whyNoCopy(c, request, adapter.scope.storeId, storeName) : null;

  const heading = useFocusOnStateChange(request.state);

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
        <Facts c={c} request={request} storeName={storeName} stores={storeNames} />
        <Lines c={c} request={request} />
        {request.overlaps.length > 0 ? (
          <>
            <h3>{c.overlaps}</h3>
            <Overlaps c={c} request={request} />
          </>
        ) : null}
        {showsOnHand(request) ? <OnHandNow c={c} request={request} /> : null}
        <WriteOffDecide
          c={c}
          request={request}
          writes={writes}
          asked={asked}
          onClose={() => setAsked(null)}
        />
        {noCopy ? <p className="d-muted">{noCopy}</p> : null}
        <Buttons
          c={c}
          actions={actions}
          request={request}
          onDecide={(kind) => {
            for (const w of [writes.approve, writes.reject, writes.cancel]) w.clear();
            setAsked(kind);
          }}
        />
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
  // A re-read the server answers with "not yours to see" takes the cached request off the screen.
  const hidden = read.inlineError && isHiddenSection(read.inlineError.kind);
  if (read.error?.kind === "not-found" || hidden) {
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
      <Request key={read.data.id} request={read.data} />
    </>
  );
}
