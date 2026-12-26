/** The wire projection of approval requests (contract `WriteOffRequest`): Jira RTV-28, RTV-46. */
import type { InventoryStatus } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import { productNamesByIds } from '../../catalog';
import type { StoreDecider } from '../../memberships';
import type { SupplierReturnDetails } from '../supplier-return-requests.port';
import { shortCloseDetails, type ShortCloseDetails } from './short-close-request.store';
import { refusalFor, someoneElseCanApprove, type LimitBody } from './write-off-evidence';
import {
  mayReject,
  valueOf,
  valueText,
  type ApprovalCause,
  type ApprovalSubject,
  type ApproverRefusal,
  type RequestKind,
  type UnknownValueCause,
} from './write-off-limit.rules';
import {
  confirmedOverlapIds,
  recordedBatchQuantities,
  requestLines,
  requestOverlaps,
  type BlockCause,
  type BlockRow,
  type LineKind,
  type LineRow,
  type OverlapKind,
  type OverlapRow,
  type RequestRow,
  type RequestState,
} from './write-off-request.store';

/** Contract `WriteOffRequestLine`. */
interface WriteOffRequestLineBody {
  readonly lineNo: number;
  readonly kind: LineKind;
  readonly tenantProductRef: string | null;
  readonly productName: string | null;
  readonly stockLocationId: string;
  readonly inventoryStatus: InventoryStatus;
  readonly trackingIdentityId: string | null;
  readonly trackingCode: string | null;
  /** RTV-77: set only while the request waits and the line takes stock of a batch. */
  readonly recordedBatchQuantity: string | null;
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly reason: string;
  readonly occurredAt: string;
  readonly unitPrice: string | null;
  readonly currencyCode: string | null;
  readonly lineValue: string | null;
  readonly unknownValueCause: UnknownValueCause | null;
}

/** Contract `WriteOffOverlap`. */
interface WriteOffOverlapBody {
  readonly lineNo: number;
  readonly id: string;
  readonly kind: OverlapKind;
  readonly committed: boolean;
  readonly quantity: string | null;
  readonly at: string;
}

/** Contract `WriteOffRequest`. */
export interface WriteOffRequestBody {
  readonly id: string;
  readonly kind: RequestKind;
  readonly storeId: string;
  readonly state: RequestState;
  readonly note: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly approvalCause: ApprovalCause | null;
  readonly limit: LimitBody;
  readonly lines: readonly WriteOffRequestLineBody[];
  /** Null when the value of any line is unknown. */
  readonly totalValue: string | null;
  readonly replacesRequestId: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly decisionReason: string | null;
  /** `lineNo` is null when the whole request is blocked. */
  readonly blocks: ReadonlyArray<{ readonly lineNo: number | null; readonly cause: BlockCause }>;
  readonly overlaps: readonly WriteOffOverlapBody[];
  readonly confirmedOverlapIds: readonly string[];
  /** By role, membership and store; a blocked request still says true. */
  readonly callerMayApprove: boolean;
  readonly callerRefusal: ApproverRefusal | null;
  /** Whoever dispatched a transfer may reject its short close, but not approve it. */
  readonly callerMayReject: boolean;
  readonly someoneElseCanApprove: boolean;
  /** Set exactly for the kind `supplier_return`. */
  readonly supplierReturn: SupplierReturnDetails | null;
  /** Set exactly for the kind `transfer_short_close`. */
  readonly shortClose: ShortCloseDetails | null;
}

/** What the projection needs from outside the request tables. */
interface RequestFacts {
  readonly blocks: readonly BlockRow[];
  readonly deciders: ReadonlyMap<string, readonly StoreDecider[]>;
  readonly returns: ReadonlyMap<string, SupplierReturnDetails>;
}

export async function toRequestBodies(
  client: PoolClient,
  caller: { readonly tenantId: string; readonly userId: string },
  requests: readonly RequestRow[],
  facts: RequestFacts,
): Promise<WriteOffRequestBody[]> {
  const ids = requests.map((r) => r.id);
  const waiting = requests.filter((r) => r.state === 'pending').map((r) => r.id);
  const lines = groupByRequest(await requestLines(client, ids));
  const blocks = groupByRequest(facts.blocks);
  const overlaps = groupByRequest(await requestOverlaps(client, waiting));
  const confirmed = await confirmedOverlapIds(client, ids);
  const recorded = new Map(
    (await recordedBatchQuantities(client, waiting)).map((row) => [`${row.requestId}:${row.lineNo}`, row.quantity]),
  );
  const closes = await shortCloseDetails(client, requests.filter((r) => r.kind === 'transfer_short_close').map((r) => r.id));
  const products = [...lines.values()].flat().flatMap((l) => (l.tenantProductRef === null ? [] : [l.tenantProductRef]));
  const names = await productNamesByIds(client, [...new Set(products)]);
  return requests.map((request) => {
    const own = lines.get(request.id) ?? [];
    return {
      ...headBody(request),
      ...approvalBody(request, caller.userId, own, facts.deciders.get(request.storeId) ?? []),
      lines: own.map((line) => lineBody(line, names, recorded.get(`${request.id}:${line.lineNo}`) ?? null)),
      totalValue: totalValue(own),
      blocks: (blocks.get(request.id) ?? []).map(({ lineNo, cause }) => ({ lineNo, cause })),
      overlaps: (overlaps.get(request.id) ?? []).map(overlapBody),
      confirmedOverlapIds: confirmed.get(request.id) ?? [],
      supplierReturn: facts.returns.get(request.id) ?? null,
      shortClose: closes.get(request.id) ?? null,
    };
  });
}

function groupByRequest<T extends { readonly requestId: string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.requestId);
    if (group) group.push(row);
    else groups.set(row.requestId, [row]);
  }
  return groups;
}

function headBody(r: RequestRow) {
  const open = r.state === 'pending' || r.state === 'expired';
  return {
    id: r.id,
    kind: r.kind,
    storeId: r.storeId,
    state: r.state,
    note: r.note,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    expiresAt: open ? r.expiresAt.toISOString() : null,
    approvalCause: r.approvalCause,
    limit: { mode: r.limitMode, limitAmount: r.limitAmount },
    replacesRequestId: r.replacesRequestId,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionReason: r.decisionReason,
  };
}

/** What decides who may approve `request`. */
export function subjectOf(request: RequestRow, lines: readonly LineRow[]): ApprovalSubject {
  return {
    kind: request.kind,
    recorderId: request.createdBy,
    barredApproverId: request.barredApproverId,
    statuses: lines.map((l) => l.inventoryStatus),
  };
}

/** Who may decide on it now; nobody once it no longer waits. */
function approvalBody(request: RequestRow, callerId: string, lines: readonly LineRow[], deciders: readonly StoreDecider[]) {
  if (request.state !== 'pending') {
    return { callerMayApprove: false, callerRefusal: null, callerMayReject: false, someoneElseCanApprove: false };
  }
  const subject = subjectOf(request, lines);
  const callerRefusal = refusalFor(subject, callerId, deciders);
  return {
    callerMayApprove: callerRefusal === null,
    callerRefusal,
    callerMayReject: mayReject(callerRefusal),
    someoneElseCanApprove: someoneElseCanApprove(subject, deciders),
  };
}

function lineBody(
  line: LineRow,
  names: ReadonlyMap<string, string>,
  recordedBatchQuantity: string | null,
): WriteOffRequestLineBody {
  return {
    lineNo: line.lineNo,
    kind: line.kind,
    tenantProductRef: line.tenantProductRef,
    productName: line.tenantProductRef === null ? null : (names.get(line.tenantProductRef) ?? null),
    stockLocationId: line.stockLocationId,
    inventoryStatus: line.inventoryStatus,
    trackingIdentityId: line.trackingIdentityId,
    trackingCode: line.trackingCode,
    recordedBatchQuantity,
    quantity: line.quantity,
    stockingUnit: line.stockingUnit,
    reason: line.reason,
    occurredAt: line.occurredAt.toISOString(),
    unitPrice: line.unitPrice,
    currencyCode: line.currencyCode,
    lineValue: line.lineValue,
    unknownValueCause: line.unknownValueCause,
  };
}

function totalValue(lines: readonly LineRow[]): string | null {
  let total = 0n;
  for (const { lineValue } of lines) {
    if (lineValue === null) return null;
    total += valueOf(lineValue);
  }
  return valueText(total);
}

function overlapBody(o: OverlapRow): WriteOffOverlapBody {
  return { lineNo: o.lineNo, id: o.id, kind: o.kind, committed: o.committed, quantity: o.quantity, at: o.at.toISOString() };
}
