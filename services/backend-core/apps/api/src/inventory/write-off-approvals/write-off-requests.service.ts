/**
 * Write-off requests: Jira RTV-28 (contract `inventory/inventory.yaml`), and the decisions on every kind of approval request:
 * Jira RTV-46.
 *
 * A request holds 1 to 100 lines that leave the stock together. When the tenant's limit lets them pass it is `recorded`
 * and the movements are written at once. Otherwise it is `pending` and stock does not change until a second person
 * approves it: all lines or none. The recorder never approves, in any role. A waiting request can be rejected by whoever
 * could approve it, cancelled by its recorder, and reads as `expired` after 30 days: then it can only be closed or sent
 * again. A return to a supplier (`purchasing`) and a Transfer closed short (`short-close-requests.service.ts`) are asked for
 * elsewhere, and are listed, approved, rejected and cancelled here by the same rules.
 *
 * Every command runs in one tenant-context transaction with its audit row, and takes its locks in the order of
 * `write-off-locks.ts`. The movements of a write-off never post to ERPNext from here (RTV-32
 * owns that).
 */
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { runWithTenantContext, type InventoryStatus } from '@data-pulse-2/db';
import type { Pool, PoolClient } from 'pg';

import { SELL_PATH_PRICING_PORT, type SellPathPricingPort } from '../../catalog';
import { InvalidCursorError } from '../../common/cursor/opaque-cursor';
import { formatQuantity, parseQuantity } from '../../common/quantity/decimal-quantity';
import { callerStoreScope, inStoreScope, MembershipRepository, scopeStoreIds } from '../../context';
import { PG_POOL } from '../../database';
import { assertReferencesInTenant, assertUnitMatchesEstablished, CrossUnitError, resolvePosition } from '../inventory-write.helpers';
import { writeManualMovement } from '../manual-movement.writer';
import { WRITE_OFF_ERP_PORT, type WriteOffErpPort } from '../write-off-posting/write-off-erp.port';
import { openWriteOffPosting, type PostWriteOff } from '../write-off-posting/write-off-posting';
import { SUPPLIER_RETURN_REQUESTS, type ReturnRefusal, type SupplierReturnRequests } from '../supplier-return-requests.port';
import { assertMovementHold, lockTrackedStock } from '../tracked-product.guard';
import {
  assertStillReachesStore,
  auditRequest,
  lockRequestGates,
  recordRequest,
  type RequestActor,
  type RequestCaller,
  type RequestedLine,
} from './approval-request';
import { ApprovalRequestReads } from './approval-request-reads';
import { lockRequestedClose } from './short-close-requests.service';
import { recordWriteOff, refusalFor, type ValuedLine } from './write-off-evidence';
import {
  isSenior,
  mayReject,
  valueOf,
  writeOffLimitOf,
  type ApproverRefusal,
  type WriteOffLimit,
} from './write-off-limit.rules';
import { lockLiveStore, lockStock, lockTenantSetting } from './write-off-locks';
import { decodeRequestCursor, encodeRequestCursor, type RequestListFilter } from './write-off-request.cursor';
import { subjectOf, type WriteOffRequestBody } from './write-off-request.projection';
import {
  decideRequest,
  isStillLive,
  lastCountLeftUncorrected,
  linesAlreadyCounted,
  listRequests,
  lockRequest,
  requestBlocks,
  requestKind,
  requestLines,
  requestOverlaps,
  storeConfirmedOverlaps,
  takenOut,
  type BlockRow,
  type LineKind,
  type LineRow,
  type OverlapRow,
  type RequestRow,
} from './write-off-request.store';

/** The approver must confirm what already took stock out since the loss, so the loss cannot lie back without end. */
const OLDEST_LOSS_DAYS = 365;

interface RequestLineInput {
  readonly kind: LineKind;
  readonly tenantProductRef: string | null;
  /** How much leaves the stock, as a positive decimal. */
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly reason: string;
  readonly occurredAt: string;
  readonly stockLocationId: string | null;
  readonly inventoryStatus: InventoryStatus | null;
  readonly trackingIdentityId: string | null;
}

export interface CreateRequestInput {
  readonly storeId: string;
  readonly note: string | null;
  /** An expired request that this one sends again. */
  readonly replacesRequestId: string | null;
  readonly lines: readonly RequestLineInput[];
}

/** Contract `WriteOffRequestList`. */
export interface WriteOffRequestListBody {
  readonly items: readonly WriteOffRequestBody[];
  readonly nextCursor: string | null;
  readonly waitingCount: number;
  readonly blockedCount: number;
  readonly oldestWaitingAt: string | null;
  readonly ownExpiredCount: number;
}

/** What approving a request does, once its goods are locked. */
interface ApprovalEffect {
  /** 409 when the goods or the document no longer allow it. */
  readonly assertPossible: () => Promise<void>;
  readonly write: () => Promise<void>;
}

const REFUSAL_MESSAGE: Readonly<Record<ApproverRefusal, string>> = {
  own_request: 'The person who recorded a request cannot decide on it.',
  not_an_approver: 'Only an owner, a tenant admin or a store manager of this store can decide on a request.',
  needs_owner_or_admin:
    'Damaged, expired or held goods, and a transfer closed short, need an owner or tenant admin as the one who records or the one who approves.',
  dispatched_transfer: 'The person who dispatched a transfer cannot approve closing it short.',
};

@Injectable()
export class WriteOffRequestsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Inject(SELL_PATH_PRICING_PORT) private readonly pricing: SellPathPricingPort | null,
    @Inject(ApprovalRequestReads) private readonly reads: ApprovalRequestReads,
    @Inject(SUPPLIER_RETURN_REQUESTS) private readonly returns: SupplierReturnRequests,
    // Nest always provides it (RTV-32). Without it no write-off is sent to ERPNext.
    @Optional() @Inject(WRITE_OFF_ERP_PORT) private readonly writeOffErp: WriteOffErpPort | null = null,
  ) {}

  /** Record at once when the limit allows it, or send for approval. */
  create(caller: RequestCaller, input: CreateRequestInput): Promise<WriteOffRequestBody> {
    return this.atStore(caller, input.storeId, async (client) => {
      const who = { tenantId: caller.tenantId, storeId: input.storeId, userId: caller.userId };
      const lines = await resolveLines(client, input);
      assertOneLinePerStock(lines);
      assertOneUnitPerProduct(lines);

      // RTV-32: first, because it takes the posting feed lock before any row lock.
      const post = await openWriteOffPosting(this.writeOffErp, client, caller.tenantId);
      await lockRequestGates(client, who);
      if (input.replacesRequestId !== null) await this.closeReplaced(client, who, input.replacesRequestId);
      await lockTrackedStock(client, caller.tenantId, lines);
      await assertShortagesMayBeRequested(client, who, lines);
      await lockStock(client, input.storeId, lines.map((l) => l.tenantProductRef));
      // Read again after the last wait: this may take stock out at once.
      await assertStillReachesStore(client, this.memberships, caller, input.storeId);
      await assertHolds(client, input.storeId, lines);

      const { memberships, pricing } = this;
      const { requestId, state, limit } = await recordRequest(client, { memberships, pricing }, who, {
        kind: 'write_off',
        note: input.note,
        replacesRequestId: input.replacesRequestId,
        lines,
      });
      assertNoneBlocked((await linesAlreadyCounted(client, requestId)).map((lineNo) => ({ lineNo, cause: 'counted' })));
      if (state === 'recorded') {
        await writeLines(client, { ...who, requestId, approvedBy: null, limit, post }, await requestLines(client, [requestId]));
      }
      return await this.reads.body(client, caller, input.storeId, requestId);
    });
  }

  list(
    caller: RequestCaller,
    query: Omit<RequestListFilter, 'tenantId'> & { readonly cursor: string | null; readonly limit: number },
  ): Promise<WriteOffRequestListBody> {
    const filter: RequestListFilter = {
      tenantId: caller.tenantId,
      storeId: query.storeId,
      state: query.state,
      canApprove: query.canApprove,
    };
    const after = query.cursor === null ? null : positionOf(query.cursor, filter);
    return this.inTenant(caller, async (client) => {
      const reader = await this.reads.reader(client, caller, await this.reachedStores(client, caller, query.storeId));
      const rows = await listRequests(client, reader, { ...filter, after, limit: query.limit + 1 });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      const summary = await this.reads.summary(client, reader);
      return {
        items: await this.reads.bodies(client, caller, page),
        nextCursor: rows.length > page.length && last ? encodeRequestCursor(filter, last) : null,
        ...summary,
        oldestWaitingAt: summary.oldestWaitingAt?.toISOString() ?? null,
      };
    });
  }

  get(caller: RequestCaller, storeId: string, requestId: string): Promise<WriteOffRequestBody> {
    return this.atStore(caller, storeId, (client) => this.reads.body(client, caller, storeId, requestId));
  }

  /** Write every line, or none. `confirmedOverlapIds` are the overlaps the approver was shown. */
  approve(
    caller: RequestCaller,
    storeId: string,
    requestId: string,
    confirmed: readonly string[],
  ): Promise<WriteOffRequestBody> {
    return this.atStore(caller, storeId, async (client) => {
      const at = { tenantId: caller.tenantId, storeId, userId: caller.userId };
      const kind = await requestKind(client, at, requestId);
      if (kind === undefined) throw new NotFoundException('Not Found');
      const postingOn = kind === 'supplier_return' && (await this.returns.lockPosting(client, caller.tenantId));
      // RTV-32: the posting feed lock before any row lock.
      const post = kind === 'write_off' ? await openWriteOffPosting(this.writeOffErp, client, caller.tenantId) : null;
      await lockTenantSetting(client, caller.tenantId, 'shared');
      // A short close moves no stock at its store, and a deleted store must not trap the goods on the way to it.
      if (kind !== 'transfer_short_close') await lockLiveStore(client, storeId);
      const request = await this.lockWaiting(client, at, requestId);
      const lines = await requestLines(client, [requestId]);
      const effect = await this.lockEffect(client, at, request, lines, { postingOn, post });

      // Read after the last wait: a role or a store access that was taken away meanwhile no longer counts.
      const refusal = await this.refusalOf(client, at, request, lines);
      if (refusal !== null) throw mayNotDecide(refusal);
      if (!(await isStillLive(client, requestId))) throw notWaiting({ ...request, state: 'expired' });
      assertNoneBlocked(await requestBlocks(client, [requestId]));
      const overlaps = await confirmedOverlaps(client, requestId, confirmed);
      await effect.assertPossible();

      await decideRequest(client, requestId, { state: 'approved', decidedBy: caller.userId, reason: null });
      await storeConfirmedOverlaps(client, { ...at, requestId }, overlaps);
      await effect.write();
      await auditRequest(client, at, requestId, 'approve', {
        kind,
        recordedBy: request.createdBy,
        lineCount: lines.length,
        confirmedOverlaps: overlaps.map(({ id, kind, committed }) => ({ id, kind, committed })),
      });
      return await this.reads.body(client, caller, storeId, requestId);
    });
  }

  /**
   * Refuse a waiting request, by the same people who could approve it, and whoever dispatched its transfer. Nothing changes.
   */
  reject(caller: RequestCaller, storeId: string, requestId: string, reason: string): Promise<WriteOffRequestBody> {
    return this.atStore(caller, storeId, async (client) => {
      const at = { tenantId: caller.tenantId, storeId, userId: caller.userId };
      const request = await this.lockWaiting(client, at, requestId);
      const refusal = await this.refusalOf(client, at, request, await requestLines(client, [requestId]));
      if (refusal !== null && !mayReject(refusal)) throw mayNotDecide(refusal);
      await decideRequest(client, requestId, { state: 'rejected', decidedBy: caller.userId, reason });
      await auditRequest(client, at, requestId, 'reject', { recordedBy: request.createdBy, reason });
      return await this.reads.body(client, caller, storeId, requestId);
    });
  }

  /** The recorder takes back a waiting or expired request; an owner or tenant admin may close an expired one. */
  cancel(caller: RequestCaller, storeId: string, requestId: string, reason: string | null): Promise<WriteOffRequestBody> {
    return this.atStore(caller, storeId, async (client) => {
      const at = { tenantId: caller.tenantId, storeId, userId: caller.userId };
      const request = await lockRequest(client, at, requestId);
      const senior = (await this.reads.reader(client, caller, [storeId])).isSenior;
      assertMayClose(request, caller.userId, senior);
      if (request.state !== 'pending' && request.state !== 'expired') throw notWaiting(request);
      await decideRequest(client, requestId, { state: 'cancelled', decidedBy: caller.userId, reason });
      await auditRequest(client, at, requestId, 'cancel', { recordedBy: request.createdBy, was: request.state, reason });
      return await this.reads.body(client, caller, storeId, requestId);
    });
  }

  private inTenant<T>(caller: RequestCaller, run: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: caller.tenantId, isPlatformAdmin: false }, run);
  }

  /** `inTenant` for the routes of one store, once that store is known to be in the caller's reach. */
  private atStore<T>(caller: RequestCaller, storeId: string, run: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.inTenant(caller, async (client) => {
      await this.reachedStores(client, caller, storeId);
      return await run(client);
    });
  }

  /** Lock the goods of a waiting request, after its row, and say what approving it does. */
  private async lockEffect(
    client: PoolClient,
    at: RequestActor,
    request: RequestRow,
    lines: readonly LineRow[],
    { postingOn, post }: { readonly postingOn: boolean; readonly post: PostWriteOff | null },
  ): Promise<ApprovalEffect> {
    const { tenantId, storeId } = at;
    const approval = { tenantId, requestId: request.id, recordedBy: request.createdBy, approvedBy: at.userId };
    const products = lines.map((l) => l.tenantProductRef);
    if (request.kind === 'transfer_short_close') {
      // Goods that arrived meanwhile are a block, so nothing is left to check.
      return { assertPossible: async () => {}, write: await lockRequestedClose(client, approval, lines[0]!.reason) };
    }
    if (request.kind === 'supplier_return') {
      const { refusal, write } = await this.returns.prepare(client, { ...approval, postingOn });
      await lockStock(client, storeId, products);
      return { assertPossible: async () => assertReturnPossible(refusal), write };
    }
    await lockTrackedStock(client, tenantId, lines);
    await lockStock(client, storeId, products);
    const limit = writeOffLimitOf({ mode: request.limitMode, amount: request.limitAmount });
    return {
      assertPossible: () => assertHolds(client, storeId, lines),
      write: () => writeLines(client, { ...approval, storeId, userId: request.createdBy, limit, post }, lines),
    };
  }

  /** Why the caller's own active membership does not let them approve this request now, or null. */
  private async refusalOf(
    client: PoolClient,
    at: RequestActor,
    request: RequestRow,
    lines: readonly LineRow[],
  ): Promise<ApproverRefusal | null> {
    const deciders = (await this.reads.deciders(client, at.tenantId, [at.storeId])).get(at.storeId.toLowerCase()) ?? [];
    return refusalFor(subjectOf(request, lines), at.userId, deciders);
  }

  /**
   * The stores the caller reaches (null: every store of the tenant), narrowed to `storeId`; a store outside them is a
   * non-disclosing 404. An owner or tenant admin decides for all their stores, whichever one is active (RT-51 D6).
   */
  private async reachedStores(client: PoolClient, caller: RequestCaller, storeId: string | null): Promise<readonly string[] | null> {
    const scope = await callerStoreScope(client, this.memberships, caller);
    if (storeId === null) return scopeStoreIds(scope);
    if (!inStoreScope(scope, storeId)) throw new NotFoundException('Not Found');
    return [storeId];
  }

  private async lockWaiting(
    client: PoolClient,
    at: RequestActor,
    requestId: string,
  ): Promise<RequestRow> {
    const request = await lockRequest(client, at, requestId);
    if (!request) throw new NotFoundException('Not Found');
    if (request.state === 'pending') return request;
    // An expired request is shown to its recorder and to seniors only.
    if (request.state === 'expired' && request.createdBy !== at.userId.toLowerCase()) {
      const role = await this.memberships.findRoleCodeForUserInTenant(at.userId, at.tenantId, client);
      if (!isSenior(role)) throw new NotFoundException('Not Found');
    }
    throw notWaiting(request);
  }

  /** Close the expired request that this one sends again, in the same transaction. */
  private async closeReplaced(
    client: PoolClient,
    who: RequestActor,
    requestId: string,
  ): Promise<void> {
    const request = await lockRequest(client, who, requestId);
    assertMayClose(
      request,
      who.userId,
      isSenior(await this.memberships.findRoleCodeForUserInTenant(who.userId, who.tenantId, client)),
    );
    if (request.kind !== 'write_off') throw new BadRequestException('Only a write-off request can be sent again as a write-off.');
    if (request.state !== 'expired') {
      throw new ConflictException({
        code: 'write_off_request_not_expired',
        message: 'Only an expired request can be sent again.',
        details: { state: request.state },
      });
    }
    await decideRequest(client, requestId, { state: 'cancelled', decidedBy: who.userId, reason: null });
    await auditRequest(client, who, requestId, 'cancel', { recordedBy: request.createdBy, was: 'expired', sentAgain: true });
  }
}

function positionOf(cursor: string, filter: RequestListFilter) {
  try {
    return decodeRequestCursor(cursor, filter);
  } catch (err) {
    if (err instanceof InvalidCursorError) throw new BadRequestException(err.message);
    throw err;
  }
}

function notWaiting(request: RequestRow): ConflictException {
  return new ConflictException({
    code: 'write_off_request_not_pending',
    message: `This request is ${request.state} and no longer waits for a decision.`,
    details: { state: request.state },
  });
}

/** The recorder at any time; an owner or tenant admin only once it expired. A stranger to it learns nothing. */
function assertMayClose(request: RequestRow | undefined, callerId: string, callerIsSenior: boolean): asserts request is RequestRow {
  if (!request) throw new NotFoundException('Not Found');
  if (request.createdBy === callerId.toLowerCase()) return;
  if (request.state === 'expired' && callerIsSenior) return;
  if (request.state === 'expired') throw new NotFoundException('Not Found');
  throw new ForbiddenException({
    code: 'write_off_cancel_forbidden',
    message: 'Only the person who recorded a request can cancel it.',
  });
}

function mayNotDecide(refusal: ApproverRefusal): ForbiddenException {
  return new ForbiddenException({
    code: 'write_off_approval_forbidden',
    message: REFUSAL_MESSAGE[refusal],
    details: { cause: refusal },
  });
}

async function resolveLines(client: PoolClient, input: CreateRequestInput): Promise<RequestedLine[]> {
  const { storeId } = input;
  const now = Date.now();
  const oldest = now - OLDEST_LOSS_DAYS * 86_400_000;
  const lines: RequestedLine[] = [];
  await assertReferencesInTenant(client, { storeIds: [storeId] });
  for (const [i, line] of input.lines.entries()) {
    const quantity = parseQuantity(line.quantity);
    if (quantity <= 0n) throw new BadRequestException('quantity must be greater than zero');
    if (Date.parse(line.occurredAt) > now) throw new BadRequestException('occurredAt cannot be in the future');
    if (Date.parse(line.occurredAt) < oldest) throw new BadRequestException(`occurredAt cannot be more than ${OLDEST_LOSS_DAYS} days ago`);
    const tenantProductRef = line.tenantProductRef?.toLowerCase() ?? null;
    const stockingUnit = line.stockingUnit.trim();
    if (tenantProductRef !== null) {
      await assertReferencesInTenant(client, { storeIds: [storeId], tenantProductRef });
      await assertUnitMatchesEstablished(client, storeId, tenantProductRef, stockingUnit);
    }
    const position = await resolvePosition(client, storeId, line);
    lines.push({
      lineNo: i + 1,
      kind: line.kind,
      tenantProductRef,
      ...position,
      trackingIdentityId: line.trackingIdentityId?.toLowerCase() ?? null,
      quantity: formatQuantity(quantity),
      stockingUnit,
      reason: line.reason.trim(),
      occurredAt: line.occurredAt,
    });
  }
  return lines;
}

/** A product has one unit at a store. Without a movement yet, the first line of the request sets it for the others. */
function assertOneUnitPerProduct(lines: readonly RequestedLine[]): void {
  const units = new Map<string, string>();
  for (const { tenantProductRef, stockingUnit } of lines) {
    if (tenantProductRef === null) continue;
    const first = units.get(tenantProductRef);
    if (first !== undefined && first !== stockingUnit) throw new CrossUnitError(first, stockingUnit);
    units.set(tenantProductRef, stockingUnit);
  }
}

/** The recorder adds up two lines for the same stock, so an approver never sees one loss twice. */
function assertOneLinePerStock(lines: readonly RequestedLine[]): void {
  const seen = new Map<string, number>();
  for (const line of lines) {
    if (line.tenantProductRef === null) continue;
    const key = [line.tenantProductRef, line.stockLocationId, line.inventoryStatus, line.trackingIdentityId].join('|');
    const first = seen.get(key);
    if (first !== undefined) {
      throw new BadRequestException({
        code: 'validation_error',
        message: `Lines ${first} and ${line.lineNo} are for the same stock. Add them up in one line.`,
      });
    }
    seen.set(key, line.lineNo);
  }
}

/**
 * A shortage found by counting belongs in a Count Session, which already has a second person and checks for late sales.
 * It may be a request only when the tenant has none, for a batch product (Count Sessions refuse it), or when the last
 * approved count left the product uncorrected.
 */
async function assertShortagesMayBeRequested(
  client: PoolClient,
  who: { readonly tenantId: string; readonly storeId: string },
  lines: readonly RequestedLine[],
): Promise<void> {
  const shortages = lines.filter((l) => l.kind === 'counted_shortage');
  if (shortages.length === 0) return;
  if (shortages.some((l) => l.tenantProductRef === null)) {
    throw new BadRequestException({ code: 'validation_error', message: 'A counted shortage names its product.' });
  }
  const setting = await client.query<{ on: boolean }>(
    `SELECT count_sessions_enabled AS on FROM tenant_inventory_settings WHERE tenant_id = $1`,
    [who.tenantId],
  );
  if (setting.rows[0]?.on !== true) return;
  for (const line of shortages) {
    // `lockTrackedStock` has checked that a line names a batch exactly when its product is tracked by batch.
    if (line.trackingIdentityId !== null) continue;
    if (await lastCountLeftUncorrected(client, who.storeId, line.tenantProductRef!)) continue;
    throw new ConflictException({
      code: 'counted_shortage_needs_count_session',
      message: 'Correct a shortage found by counting in a Count Session.',
      details: { lineNo: line.lineNo },
    });
  }
}

async function assertHolds(
  client: PoolClient,
  storeId: string,
  lines: ReadonlyArray<Pick<LineRow, 'tenantProductRef' | 'trackingIdentityId' | 'quantity' | 'stockLocationId' | 'inventoryStatus'>>,
): Promise<void> {
  for (const line of lines) {
    await assertMovementHold(client, {
      storeId,
      tenantProductRef: line.tenantProductRef,
      trackingIdentityId: line.trackingIdentityId,
      quantity: takenOut(line.quantity),
      position: { stockLocationId: line.stockLocationId, inventoryStatus: line.inventoryStatus },
    });
  }
}

function assertNoneBlocked(blocks: readonly Pick<BlockRow, 'lineNo' | 'cause'>[]): void {
  if (blocks.length === 0) return;
  if (blocks.some((b) => b.cause === 'transfer_changed')) {
    throw new ConflictException({
      code: 'transfer_changed',
      message: 'Goods of this transfer arrived after the request, or it was closed. Cancel the request, and ask again for what is still missing.',
    });
  }
  throw new ConflictException({
    code: 'adjustment_superseded',
    message:
      'Stock of this request is being counted, or was counted or moved, so the same goods could be taken off twice.',
    details: { blocks: blocks.map(({ lineNo, cause }) => ({ lineNo, cause })) },
  });
}

function assertReturnPossible(cause: ReturnRefusal | null): void {
  if (cause === null) return;
  throw new ConflictException({
    code: 'return_no_longer_possible',
    message: 'This return can no longer be recorded. Cancel or reject the request.',
    details: { cause },
  });
}

/** The overlaps the approver confirmed, or 409 when a committed one was not. Ids that are no overlap are ignored. */
async function confirmedOverlaps(
  client: PoolClient,
  requestId: string,
  confirmed: readonly string[],
): Promise<OverlapRow[]> {
  const sent = new Set(confirmed.map((id) => id.toLowerCase()));
  const overlaps = new Map((await requestOverlaps(client, [requestId])).map((o) => [o.id, o]));
  const missing = [...overlaps.values()].filter((o) => o.committed && !sent.has(o.id));
  if (missing.length > 0) {
    throw new ConflictException({
      code: 'adjustment_overlap_unconfirmed',
      message: 'Another write-off, supplier return, move or count of the same goods may already include this loss. Check it and confirm.',
      details: { overlapIds: missing.map((o) => o.id) },
    });
  }
  return [...overlaps.values()].filter((o) => sent.has(o.id));
}

/** The value a stored line was shown with. */
function valuedLine(line: LineRow): ValuedLine {
  return {
    price: line.unitPrice === null ? null : { amount: line.unitPrice, currencyCode: line.currencyCode ?? '' },
    value:
      line.lineValue === null
        ? { known: false, cause: line.unknownValueCause! }
        : { known: true, value: valueOf(line.lineValue) },
  };
}

/** One movement and one evidence record per line, in the recorder's name. */
async function writeLines(
  client: PoolClient,
  request: {
    readonly tenantId: string;
    readonly storeId: string;
    /** The recorder. */
    readonly userId: string;
    readonly requestId: string;
    readonly approvedBy: string | null;
    readonly limit: WriteOffLimit;
    /** RTV-32: null while the tenant does not send write-offs to ERPNext. */
    readonly post: PostWriteOff | null;
  },
  lines: readonly LineRow[],
): Promise<void> {
  const { tenantId, storeId, userId, requestId, approvedBy, limit, post } = request;
  for (const line of lines) {
    const movement = await writeManualMovement(
      client,
      {
        tenantId,
        storeId,
        userId,
        movementType: 'outbound',
        quantity: takenOut(line.quantity),
        stockingUnit: line.stockingUnit,
        tenantProductRef: line.tenantProductRef,
        reason: line.reason,
        occurredAt: line.occurredAt.toISOString(),
        saleId: null,
        saleLineId: null,
        terminalEventRef: null,
        position: { stockLocationId: line.stockLocationId, inventoryStatus: line.inventoryStatus },
        trackingIdentityId: line.trackingIdentityId,
      },
      { actorUserId: approvedBy ?? userId, metadata: { requestId, lineNo: line.lineNo, recordedBy: userId } },
      post,
    );
    await recordWriteOff(client, {
      movementId: movement.id,
      tenantId,
      storeId,
      recordedBy: userId,
      limit,
      valued: valuedLine(line),
      source: { kind: 'request', reason: line.reason, requestId, lineNo: line.lineNo, approvedBy },
    });
  }
}
