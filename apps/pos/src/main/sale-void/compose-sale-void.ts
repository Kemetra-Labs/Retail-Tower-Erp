/**
 * RT-530 — composition of the sale-void domain (used by `src/main/index.ts`).
 *
 * Builds journal repository, audit, client, send engine and service from
 * primitive dependencies, and schedules the background send. Kept out of
 * `index.ts` so the wiring is unit-tested.
 *
 * The send engine's credential is the signed-in operator's own: a manager or
 * admin's envelope (`getOperatorEnvelope`, the token reader sale sync also
 * uses), or, for a CASHIER (RT-1403, RT-530 c12029), the paired terminal's
 * device bearer (`getDeviceToken`) with the cashier's own `operatorUserId`. A
 * void is sent only while its REQUESTER is that operator.
 *
 * RT-1403 S2: the cash of a void leaves the drawer only through the fail-closed payout
 * (`sale-void-payout.ts`: a confirmed void, an open shift, the void's day and shift) or a
 * manager-attested cash exception; the cash-up counts the payout record, never the request.
 */
import { randomUUID } from 'node:crypto';

import type { DatabaseHandle } from '../db/client.js';
import { deviceSeqToSend } from '../device-health/device-seq.js';
import type { DrawerKickTransport } from '../drawer/drawer-kick-transport.js';
import type { DrawerSlot } from '../drawer/drawer-slot.js';
import type {
  ApprovalSubjectResolver,
  ManagerApprovalService,
} from '../operator/manager-approval-service.js';
import type { OperatorSessionRecord } from '../operator/session-manager.js';
import { resolveSessionScope } from '../operator/resolve-session-scope.js';
import type { SaleAuditEmitter } from '../sales/audit-emitter.js';
import { createSaleAccessPolicy } from '../sales/sale-access-policy.js';
import { bindSalesRepository, type SaleRow } from '../sales/repositories/sales.repository.js';
import { DEFAULT_CURRENCY_CODE } from '../sales-sync/create-sale-sync-client.js';
import { createSaleSyncStateRepo } from '../sales-sync/sale-sync-state-repo.js';
import { createSellingUserIdResolver } from '../sales-sync/selling-user-id.js';
import { DRAIN_MARGIN_MS } from '../sales-sync/settled-within.js';
import { releasedByCloseSql } from '../returns/returns-dispositions-repository.js';
import { kickReturnDrawer } from '../returns/returns-drawer.js';
import { uuidv7 } from '../returns/uuidv7.js';
import { createShiftCashupRepo } from '../shift-cashup/shift-cashup-repo.js';
import { BusinessDayError, businessDayOf } from '../../shared/time/business-day.js';
import { createSaleVoidAudit, type SaleVoidAuditSink } from './sale-void-audit.js';
import {
  SALE_VOID_REQUEST_TIMEOUT_MS,
  createSaleVoidClient,
  type CreateSaleVoidClientDeps,
} from './sale-void-client.js';
import { createSaleVoidPayout, type DrawerResult } from './sale-void-payout.js';
import { createSaleVoidPayoutRepository } from './sale-void-payout-repository.js';
import {
  createSaleVoidRepository,
  type SaleVoidRepository,
  type VoidScope,
} from './sale-void-repository.js';
import { toVoidSender, toVoidSession } from './sale-void-session.js';
import { createSaleVoidService, type SaleVoidService } from './sale-void-service.js';
import { createSaleVoidSync, type SaleVoidSync } from './sale-void-sync.js';

export interface SaleVoidLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface ComposeSaleVoidDeps {
  readonly db: DatabaseHandle;
  /** Backend-Core base URL and fetch. */
  readonly http: Omit<CreateSaleVoidClientDeps, 'timeoutMs'>;
  /** The signed-in operator's envelope, read in-process per use; never bridged. */
  readonly getOperatorEnvelope: () => string | null;
  /**
   * RT-1403: the paired terminal's device token for a CASHIER's void, read in process per send
   * (the sendable read: null unless paired, null once revoked); never bridged. Never rejects.
   * Omitted: cashier voids wait (no device credential).
   */
  readonly getDeviceToken?: () => Promise<string | null>;
  readonly getSession: () => OperatorSessionRecord | null;
  /** The live paired terminal id; null while unpaired or revoked. */
  readonly getTerminalId: () => string | null;
  readonly isSessionLocked: () => boolean;
  readonly isEnabled: () => boolean;
  readonly approvals: Pick<ManagerApprovalService, 'consume' | 'evidence'>;
  /** RT-1403 S2: the sale drawer's hardware port (the same instance sales and returns use). */
  readonly drawer: DrawerKickTransport;
  /**
   * RT-1403 S2 (M1): the terminal's one drawer slot, shared with the returns payout. Production passes
   * the terminal's; absent, the payout holds one of its own.
   */
  readonly drawerSlot?: DrawerSlot;
  readonly auditSink: SaleVoidAuditSink;
  /**
   * RT-741: records `sale.access.refused` for the shared RT-546 gate that
   * `saleVoid.lookup` runs (the same emitter the sales and receipts bridges use).
   */
  readonly accessAudit: Pick<SaleAuditEmitter, 'emitRaw'>;
  readonly logger: SaleVoidLogger;
  readonly now: () => string;
  /** The terminal's capture currency (the sale-sync capture's own source). */
  readonly captureCurrencyCode?: string;
  /**
   * The business day of an instant; defaults to {@link voidBusinessDay}, the
   * store business day. Tests may pin a simpler day function.
   */
  readonly localDayOf?: (iso: string) => string;
  /**
   * RT-1553: the returns domain's live late-commit check of a sale (best effort, never rejects), run
   * before a void is quoted. Absent: no check.
   */
  readonly checkLateReturns?: (saleId: string) => Promise<void>;
}

export interface ComposedSaleVoid {
  readonly service: SaleVoidService;
  readonly sync: SaleVoidSync;
  readonly repo: SaleVoidRepository;
  /**
   * Latch the domain stopped (RT-198): every `saleVoid.*` call answers
   * `void_unavailable`, no send starts, and a send in flight writes nothing when
   * it settles (the DB closes right after). Idempotent and synchronous.
   */
  readonly stop: () => void;
}

/**
 * RT-552 (RT-545 S3) — the store business day (`YYYY-MM-DD`, Africa/Cairo) of
 * an ISO instant, through the shared RT-550 module: never the Windows or
 * process zone. Backend-Core refuses a void whose `businessDate` is not the
 * sale's `business_date` (422 `void_outside_business_day`), which it computes
 * in the store zone. An unreadable instant (`BusinessDayError`) is marked so
 * it never matches a real day; any other fault surfaces instead of being
 * masked as a silent `not_same_day` refusal.
 */
export function voidBusinessDay(iso: string): string {
  try {
    return businessDayOf(iso);
  } catch (error) {
    if (error instanceof BusinessDayError) return `invalid:${iso}`;
    throw error;
  }
}

/**
 * RT-1403 S2: kick the drawer for a void payout, as the closed answer the payout needs. Reuses the
 * RT-15 wrapper (deadline; a throw or an answer outside the contract is a failure, never "opened").
 * `no_drawer_configured` (RT-531: the terminal has no drawer) completes as `no_drawer`.
 */
export async function kickVoidDrawer(transport: DrawerKickTransport): Promise<DrawerResult> {
  const outcome = await kickReturnDrawer(transport);
  if (outcome.ok) return 'opened';
  return outcome.reason === 'no_drawer_configured' ? 'no_drawer' : 'failed';
}

/**
 * The manager-approval subject resolvers of the void domain, bound once the domain exists
 * (`ref.current`): the void itself (`sale.void`, subject = the local sale id) and RT-1403 S2's
 * cash exception (`sale.void_cash_exception`, subject = the void).
 */
export function saleVoidApprovalResolvers(ref: {
  readonly current: Pick<ComposedSaleVoid, 'service'> | null;
}): Record<'sale.void' | 'sale.void_cash_exception', ApprovalSubjectResolver> {
  return {
    'sale.void': (input) => ref.current?.service.approvalSubject(input) ?? null,
    'sale.void_cash_exception': (input) =>
      ref.current?.service.cashExceptionApprovalSubject({ subjectRef: input.subjectRef }) ?? null,
  };
}

interface Row1 {
  get(...params: unknown[]): unknown;
}

/**
 * A live return blocks a void of its sale (`has_return`). RT-1498 S4: a return the till closed as
 * "not recorded" (migration 0070, a terminal disposition) is not live; a needs_support one still is.
 * RT-1553: a closed return later seen recorded (the late commit, migration 0071) is live again.
 */
export const LIVE_RETURN_SQL = `
  SELECT 1 FROM return_journal
   WHERE sale_id = ? AND state IN ('pending', 'unknown', 'confirmed', 'paid_out')
     AND NOT ${releasedByCloseSql('return_journal')}
   LIMIT 1`;

export function composeSaleVoid(deps: ComposeSaleVoidDeps): ComposedSaleVoid {
  const { db, now } = deps;
  let stopped = false;
  const isStopped = (): boolean => stopped;
  const repo = createSaleVoidRepository(db);
  const sales = bindSalesRepository(db);
  const saleRefs = createSaleSyncStateRepo(db);
  const sellers = createSellingUserIdResolver({
    db,
    onLookupFailed: () => {
      deps.logger.warn({}, 'sale_void:seller_lookup_failed');
    },
  });
  const hasLiveReturn = db.prepare(LIVE_RETURN_SQL) as Row1;
  const audit = createSaleVoidAudit({ sink: deps.auditSink, now, newEventId: randomUUID });
  // RT-741: the shared RT-546 gate, over the same live session and lock.
  const access = createSaleAccessPolicy({
    getCurrentSession: () => resolveSessionScope(deps.getSession(), deps.getTerminalId()),
    isSessionLocked: deps.isSessionLocked,
    auditEmitter: deps.accessAudit,
    now,
  });

  /**
   * The selling cashier's `users.id` from the sale's own settled event, when
   * provable. The resolver never throws: a failed lookup holds the sale (no
   * `device` route), and Backend-Core still refuses the seller as approver.
   */
  function sellerUserIdOf(sale: SaleRow): string | undefined {
    const route = sellers.resolve([sale], sale.terminal_id).get(sale.sale_id);
    return route?.kind === 'device' ? route.operatorUserId.toLowerCase() : undefined;
  }

  /** The sale's stored Backend-Core reference, or null while it has not synced. */
  const saleRefOf = (scope: VoidScope, saleId: string): string | null =>
    saleRefs.findServerSaleRefBySaleId(
      { tenantId: scope.tenantId, branchId: scope.branchId },
      saleId,
    );

  const currentSender = () => {
    const session = deps.getSession();
    const terminalId = deps.getTerminalId();
    if (session === null || terminalId === null) return null;
    return toVoidSender(session, terminalId, deps.getOperatorEnvelope());
  };

  const voidSession = () => {
    const session = deps.getSession();
    const terminalId = deps.getTerminalId();
    if (session === null || terminalId === null) return null;
    return toVoidSession(session, terminalId, deps.getOperatorEnvelope());
  };
  const shifts = createShiftCashupRepo(db);
  const localDayOf = deps.localDayOf ?? voidBusinessDay;
  const payout = createSaleVoidPayout({
    isEnabled: deps.isEnabled,
    isStopped,
    isSessionLocked: deps.isSessionLocked,
    getSession: voidSession,
    voids: repo,
    payouts: createSaleVoidPayoutRepository(db),
    openShift: (scope) => shifts.findOpenShift(scope),
    approvals: deps.approvals,
    kickDrawer: () => kickVoidDrawer(deps.drawer),
    ...(deps.drawerSlot === undefined ? {} : { drawerSlot: deps.drawerSlot }),
    audit,
    localDayOf,
    now,
    newPayoutId: randomUUID,
  });

  const service = createSaleVoidService({
    isEnabled: deps.isEnabled,
    getSession: voidSession,
    isSessionLocked: deps.isSessionLocked,
    access,
    sales,
    repo,
    payout,
    hasLiveReturn: (saleId) => hasLiveReturn.get(saleId) !== undefined,
    ...(deps.checkLateReturns === undefined ? {} : { checkLateReturns: deps.checkLateReturns }),
    approvals: deps.approvals,
    sellerUserIdOf,
    saleRef: saleRefOf,
    currentSender,
    audit,
    now,
    newVoidId: randomUUID,
    newExternalId: () => `pos-pulse-void:${uuidv7()}`,
    localDayOf,
    captureCurrencyCode: deps.captureCurrencyCode ?? DEFAULT_CURRENCY_CODE,
    isStopped,
  });

  const sync = createSaleVoidSync({
    repo,
    client: createSaleVoidClient(deps.http),
    ...(deps.getDeviceToken === undefined ? {} : { deviceToken: deps.getDeviceToken }),
    saleRef: saleRefOf,
    audit,
    currentSender,
    transaction: (fn) => db.transaction(fn)(),
    now,
    logger: deps.logger,
    isStopped,
    // RT-1636: the void's event sequence number while the device-sequence gate is open.
    deviceSeqFor: (voidId) => deviceSeqToSend(db, deps.getTerminalId(), 'void', voidId),
  });

  return {
    service,
    sync,
    repo,
    stop: () => {
      stopped = true;
    },
  };
}

/** The longest the stop waits for a pass in flight: the request timeout plus the drain margin. */
export const SALE_VOID_DRAIN_TIMEOUT_MS = SALE_VOID_REQUEST_TIMEOUT_MS + DRAIN_MARGIN_MS;

export interface ScheduleSaleVoidInput {
  readonly sync: Pick<SaleVoidSync, 'tick' | 'drain'>;
  /** Latches the domain stopped (`ComposedSaleVoid.stop`). */
  readonly stopDomain: () => void;
  readonly intervalMs: number;
  readonly drainTimeoutMs: number;
  readonly logger: Pick<SaleVoidLogger, 'error'>;
}

/**
 * Run one send pass now (startup) and then every `intervalMs`. Each pass reads
 * its sender live, so a requester who signs in later is picked up without a
 * restart. Returns the worker stopper (called synchronously right before the DB
 * closes): it clears the interval and latches the domain stopped, and returns a
 * promise that settles when the pass in flight is done (bounded by `drainTimeoutMs`).
 */
export function scheduleSaleVoidSync(input: ScheduleSaleVoidInput): () => Promise<void> {
  const run = (): void => {
    input.sync.tick().catch((err: unknown) => {
      input.logger.error({ err }, 'sale_void_sync:tick_unexpected');
    });
  };
  run();
  const timer = setInterval(run, input.intervalMs);
  return () => {
    clearInterval(timer);
    input.stopDomain();
    return input.sync.drain(input.drainTimeoutMs);
  };
}
