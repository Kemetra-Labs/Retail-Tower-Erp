import { DateTime, useT } from "@/i18n";
import { formatMoney } from "@/i18n/format";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { Link } from "react-router";
import { Mono } from "../panel/Mono";
import { REASON_KEY } from "./ReturnSheet";
import { purchasingPath } from "./purchasingPaths";
import { useKindFactsCopy } from "./requestKindsCopy";
import { transfersPath } from "./transfersLogic";
import { Fact, Who } from "./writeOffParts";
import type { WriteOffsCopy } from "./writeOffsCopy";

/**
 * RTV-46 what an approver needs to know about a return to a supplier or a transfer closed short,
 * beside the facts every request has. Costs, names and dates are the server's.
 */

/** Why the goods go: the reasons on a write-off's lines, or the request's one reason. */
export function RequestReason({
  request,
}: Readonly<{ request: WriteOffRequest }>): React.JSX.Element {
  const t = useT();
  const { supplierReturn, shortClose } = request;
  if (supplierReturn) {
    return (
      <>
        {t(REASON_KEY[supplierReturn.reason])} · <bdi dir="auto">{supplierReturn.supplierName}</bdi>
      </>
    );
  }
  const reasons = shortClose ? [shortClose.reason] : request.lines.map((l) => l.reason);
  return <bdi dir="auto">{[...new Set(reasons)].join(" · ")}</bdi>;
}

interface KindProps {
  c: WriteOffsCopy;
  me: string;
  people: ReadonlyMap<string, string>;
  stores: ReadonlyMap<string, string>;
}
type ShortCloseProps = KindProps & { detail: NonNullable<WriteOffRequest["shortClose"]> };

/** What the goods cost, and whether they had left: an approver must see both, also in the list. */
function ReturnCost({
  detail,
}: Readonly<{ detail: NonNullable<WriteOffRequest["supplierReturn"]> }>) {
  const w = useKindFactsCopy();
  return (
    <>
      <Fact label={w.cost}>
        <Mono value={formatMoney(detail.totalCost, detail.currencyCode)} />
      </Fact>
      <Fact label={w.goodsLeft}>{detail.goodsLeft ? w.goodsLeftYes : w.goodsLeftNo}</Fact>
    </>
  );
}

/** Where the goods went and who handled them on each side. */
function Journey({ c, detail, me, people, stores }: Readonly<ShortCloseProps>) {
  const w = useKindFactsCopy();
  const store = (id: string) => stores.get(id) ?? c.nameUnknown;
  return (
    <>
      <Fact label={w.from}>
        <bdi>{store(detail.sourceStoreId)}</bdi>
      </Fact>
      <Fact label={w.to}>
        <bdi>{store(detail.destinationStoreId)}</bdi>
      </Fact>
      <Fact label={w.dispatchedBy}>
        <Who c={c} id={detail.dispatchedBy} me={me} names={people} />
      </Fact>
      <Fact label={w.receivedBy}>
        {detail.receivedBy.length === 0 ? (
          w.nobodyReceived
        ) : (
          <ul className="d-wo-products">
            {detail.receivedBy.map((id) => (
              <li key={id}>
                <Who c={c} id={id} me={me} names={people} />
              </li>
            ))}
          </ul>
        )}
      </Fact>
    </>
  );
}

function ReturnFacts({
  request,
  detail,
}: Readonly<{
  request: WriteOffRequest;
  detail: NonNullable<WriteOffRequest["supplierReturn"]>;
}>) {
  const t = useT();
  const w = useKindFactsCopy();
  const undecided = !detail.returnId;
  return (
    <>
      <dl className="d-stock-meta">
        <Fact label={w.supplier}>
          <bdi dir="auto">{detail.supplierName}</bdi>
        </Fact>
        <Fact label={w.returnReason}>{t(REASON_KEY[detail.reason])}</Fact>
        <Fact label={w.returnDate}>
          <Mono value={detail.businessDate} />
        </Fact>
        <ReturnCost detail={detail} />
      </dl>
      {request.state === "pending" && !detail.goodsLeft ? (
        <p className="d-muted">{w.datedOnApproval}</p>
      ) : null}
      {detail.invoiceId ? <p className="d-muted">{w.billed}</p> : null}
      {undecided || detail.goodsLeft ? null : <p>{w.handOver}</p>}
      {undecided ? null : (
        <p>
          <Link className="d-btn" to={`${purchasingPath("returns")}?store=${request.storeId}`}>
            {w.openReturns}
          </Link>
        </p>
      )}
    </>
  );
}

function ShortCloseFacts({ c, detail, me, people, stores }: Readonly<ShortCloseProps>) {
  const w = useKindFactsCopy();
  return (
    <>
      <dl className="d-stock-meta">
        <Fact label={c.reason}>
          <bdi dir="auto">{detail.reason}</bdi>
        </Fact>
        <Fact label={w.dispatchedAt}>
          <DateTime value={detail.dispatchedAt} />
        </Fact>
        <Journey c={c} detail={detail} me={me} people={people} stores={stores} />
      </dl>
      <p>
        <Link className="d-btn" to={transfersPath(detail.transferId)}>
          {w.openTransfer}
        </Link>
      </p>
    </>
  );
}

/** The people a request names beside who recorded and who decided it. */
export const peopleOf = (request: WriteOffRequest): string[] =>
  request.shortClose ? [request.shortClose.dispatchedBy, ...request.shortClose.receivedBy] : [];

/** The facts an approver needs before ticking a row of the list. */
export function RowKindFacts({
  request,
  ...rest
}: Readonly<KindProps & { request: WriteOffRequest }>): React.JSX.Element | null {
  if (request.supplierReturn) return <ReturnCost detail={request.supplierReturn} />;
  return request.shortClose ? <Journey {...rest} detail={request.shortClose} /> : null;
}

export function RequestKindFacts({
  c,
  request,
  me,
  people,
  stores,
}: Readonly<KindProps & { request: WriteOffRequest }>): React.JSX.Element | null {
  if (request.supplierReturn) {
    return <ReturnFacts request={request} detail={request.supplierReturn} />;
  }
  if (request.shortClose) {
    return (
      <ShortCloseFacts c={c} detail={request.shortClose} me={me} people={people} stores={stores} />
    );
  }
  return null;
}
