/**
 * RT-15 S2 — the main-process return domain behind the `returns.*` bridge.
 *
 * Every call passes the same admission gate, in order:
 *   1. `POS_PULSE_FEATURE_RETURNS` on (default on since RT-1180; explicit false is the kill switch), else `feature_disabled`;
 *   2. an operator session on a paired terminal, else `no_session`;
 *   3. role manager or admin, checked here in main (D-b, AC2), else
 *      `role_denied` — audited.
 *
 * A return is then built only from a LIVE `readSale` (D-a). The sale is looked
 * up by its sale number on this terminal and, RTV-152 (which replaces D-d),
 * among the store's sales on Backend-Core, so a sale another till made can be
 * returned here; when more than one sale carries the number the manager picks.
 * A sale of this till passes the shared RT-546 own-sales rule (RT-741, defence
 * in depth behind D-b: a cashier, were one ever admitted, gets `role_denied`
 * for another operator's sale) and must be synced with a stored server
 * `saleRef` (AC3); its lines must match the till's frozen record. Every sale
 * must be not voided, with something returnable (AC4), and cash-only (D-c): for
 * another till's sale the server's tender record alone must prove it. Quantities are whole, 1..returnable (D-e, AC5);
 * the refund is priced exactly by the contract rule (AC6). The return is
 * journaled BEFORE it is sent (AC8) and sent by the shared dispatcher, so a
 * timeout leaves it `unknown`, never success (AC9/AC10). Every refusal after
 * admission is audited (AC11).
 *
 * RT-1498 S4/S5: `escalate` hands ONE unresolved return to support: a `needs_support` disposition
 * (migration 0070) with the audit `sale.return.needs_support`, backed by a single-use RT-114
 * approval of kind `return.resolve_unknown` bound to this return and to the disposition `escalate`
 * (owner decision RT-1498 c18144 item 1). The approval, the disposition and the audit commit in one
 * local transaction: a refused escalation spends nothing and writes nothing. It only restricts: no
 * automatic resend, the sale stays blocked, and the explicit resend still works.
 *
 * Shutdown (RT-198): once the domain is stopped every call answers
 * `shutting_down` before it touches the database, and a call whose await was
 * in flight at stop checks the latch first when it resumes: every post-await
 * recheck goes through the shared `latchedRecheck`, so it reads and writes
 * nothing (no session read, no journal row, no audit). Shutdown is not an
 * operator refusal: `refuse` never audits it (AC11 does not apply), and the
 * DB may already be closed.
 */
import type { ManagerApprovalService } from '../operator/manager-approval-service.js';
import type {
  LocalReturnRefusal,
  ReturnJournalView,
  ReturnLineInput,
  ReturnQuoteView,
  ReturnsBridgeAPI,
  ReturnsListResponse,
  ReturnsLookupRequest,
  ReturnsLookupResponse,
  ReturnsQuoteRequest,
  ReturnsQuoteResponse,
  ReturnsEscalateRequest,
  ReturnsEscalateResponse,
  ReturnsRefusalReason,
  ReturnsRefused,
  ReturnsResendRequest,
  ReturnsResendResponse,
  ReturnsResolveResponse,
  ReturnsSubmitRequest,
  ReturnsSubmitResponse,
  SaleChoiceView,
} from '../../shared/returns/types.js';
import type { SaleRow, SalesRepository } from '../sales/repositories/sales.repository.js';
import { saleNumberDayIn } from '../../shared/sales/sale-number-display.js';
import { SALE_OWNERSHIP_REFUSAL, saleOwnerFilter } from '../sales/sale-access-policy.js';
import type { SaleSyncStateRepo } from '../sales-sync/sale-sync-state-repo.js';
import { auditRefusal, type ReturnActor, type ReturnsAudit } from './returns-audit.js';
import {
  SHUTTING_DOWN,
  latchedRecheck,
  type AuthSnapshot,
  type AuthorizedActor,
  type ReturnsAuthorizer,
} from './returns-auth.js';
import type { ReadSaleOutcome, ReturnsClient } from './returns-client.js';
import type { DispatchOutcome, ReturnsDispatcher } from './returns-dispatch.js';
import {
  isClosedState,
  type ReturnDispositionsRepository,
} from './returns-dispositions-repository.js';
import { isDisposable, spendResolveApproval } from './returns-resolve-approval.js';
import type { ReturnOriginRepository } from './returns-origin-repository.js';
import type { StoreSale, StoreSales } from './returns-store-sales.js';
import { assessSale, buildRecordReturnBody, quoteReturn, viewLines } from './returns-quote.js';
import type { LineDetail } from './returns-payout-repository.js';
import type { LateCommitDetector } from './returns-late-commit.js';
import type { JournalEntry, ReturnsRepository } from './returns-repository.js';
import type { ResolveSummary } from './returns-resolver.js';
import { isExpectedSale } from './returns-verify.js';
import { isUuid } from './returns-wire.js';
import { slipLineName } from './returns-slip.js';
import { cashOnlyVerdict, localTenderEvidence, serverTenderEvidence } from './returns-tender.js';
import { toJournalView } from './returns-views.js';
import type { WireSale } from './returns-wire.js';

export type { ReturnsSession } from './returns-auth.js';

/**
 * The journal-side bridge methods (S2); payout and slip live in `returns-payout` (S4), the status read
 * and the close in `returns-close-service` (RT-1498 close slice).
 */
export type ReturnsCoreAPI = Omit<
  ReturnsBridgeAPI,
  'payout' | 'reprintSlip' | 'readStatus' | 'close'
>;

/**
 * RT-196 S1 — the per-row resend. Reached by the renderer through the
 * `returns:resend` channel (RT-1498, §A4 record C-1) as `ReturnsBridgeAPI.resend`.
 */
export interface ReturnsResendAPI {
  resend(req: ReturnsResendRequest): Promise<ReturnsResendResponse>;
}

export interface ReturnsServiceDeps {
  /** The terminal's capture currency (the sale-sync capture's own source). */
  readonly captureCurrencyCode: string;
  /** The single authorization choke point (admission + every re-check). */
  readonly authorizer: ReturnsAuthorizer;
  readonly sales: Pick<SalesRepository, 'findByNumber'>;
  readonly saleRefs: Pick<SaleSyncStateRepo, 'findServerSaleRefBySaleId'>;
  /**
   * RTV-152: the store's sales with a given number (Backend-Core). Absent: only this till's own
   * sales can be returned.
   */
  readonly storeSales?: StoreSales;
  /**
   * RT-530: a sale with a live void (requested, sent or confirmed) is not
   * returnable here, whatever Backend-Core has recorded so far: a return would
   * make the void a 409. Absent: no void guard (the server's own `voided` still
   * refuses a confirmed one).
   */
  readonly voids?: { readonly blocksReturn: (saleId: string) => boolean };
  readonly client: Pick<ReturnsClient, 'readSale'>;
  readonly repo: ReturnsRepository;
  readonly dispatcher: ReturnsDispatcher;
  readonly resolver: { resolveOnce(actor: AuthSnapshot): Promise<ResolveSummary> };
  readonly audit: ReturnsAudit;
  readonly now: () => string;
  readonly newReturnId: () => string;
  readonly newExternalId: () => string;
  /**
   * RT-1543: mint the refund allocation's stable ref (UUIDv7) for a NEW return; it is part of the
   * journaled body, so it never changes on a retry. Absent, or answering undefined (a till that
   * cannot report executions): the tender carries none (the pre-RT-1543 body), and the return never
   * reports a refund execution.
   */
  readonly newAllocationRef?: () => string | undefined;
  /** RT-15 S4: renderer views of journal rows, with their payouts. */
  readonly views: (entries: readonly JournalEntry[]) => ReturnJournalView[];
  /**
   * RT-15 S4: write the slip facts of the journaled lines (name, amount),
   * inside the journal insert transaction.
   */
  readonly recordLineDetails: (returnId: string, details: readonly LineDetail[]) => void;
  /** RT-198: true once the return domain is stopping (app shutdown). */
  readonly isStopped: () => boolean;
  /** RT-1498 S4: the dispositions of the journal's returns (migration 0070). */
  readonly dispositions: Pick<ReturnDispositionsRepository, 'stateOf' | 'insert'>;
  /**
   * RT-1553: before a new return of a sale is quoted or submitted, a status read of each return of
   * that sale the till closed as not recorded; a late commit refuses `unresolved_return_exists`.
   * Absent: no check (the background sweep still runs).
   */
  readonly lateCommits?: Pick<LateCommitDetector, 'checkSale'>;
  /** RT-1498 S4: run `fn` in one local DB transaction (approval, disposition, audit). */
  readonly transaction: <T>(fn: () => T) => T;
  /** RT-1498 S4: the id of a new disposition (a UUID). */
  readonly newDispositionId: () => string;
  /**
   * RT-1498 S4/S5: what `escalate` spends: the approval service and the live operator's `users.id`.
   * Absent: `escalate` refuses with `approval_invalid` (fail closed).
   */
  readonly escalation?: {
    readonly approvals: Pick<ManagerApprovalService, 'consume' | 'evidence'>;
    readonly userId: () => string | null;
  };
  /**
   * RT-1498 (`0073_return_journal_origin`): stores/reads the `users.id` that journaled each return.
   */
  readonly origins: Pick<ReturnOriginRepository, 'recordOrigin' | 'originUserIdOf'>;
}

/** How many journal rows `returns.list` shows. */
export const RETURNS_LIST_LIMIT = 50;

type Operation = 'lookup' | 'quote' | 'submit' | 'resolve' | 'list' | 'resend' | 'escalate';

/**
 * The sale a request names: one this till made, or (RTV-152, `row` null) one only the server knows.
 * `saleId` is the local id, or the server's ref for a sale with no local row.
 */
interface Target {
  readonly row: SaleRow | null;
  readonly saleId: string;
  readonly saleNumber: string;
  readonly saleRef: string;
}

/** A live, returnable sale: which sale, and the server view. */
interface LiveSale extends Target {
  readonly wire: WireSale;
}

interface Ids {
  readonly returnId?: string;
  readonly saleId?: string;
  readonly saleRef?: string;
}

type Admitted = { readonly kind: 'ok'; readonly actor: AuthSnapshot } | ReturnsRefused;
type Choose = { readonly kind: 'choose'; readonly sales: readonly SaleChoiceView[] };
type Resolved = { readonly kind: 'ok'; readonly target: Target } | Choose | ReturnsRefused;
type Loaded = { readonly kind: 'ok'; readonly sale: LiveSale } | Choose | ReturnsRefused;
type Checked = { readonly kind: 'ok'; readonly sale: WireSale } | ReturnsRefused;

/** The sale ids known from an awaited load, for refusal audits. */
function idsOf(awaited: Loaded | null): Ids {
  if (awaited?.kind !== 'ok') return {};
  return { saleId: awaited.sale.saleId, saleRef: awaited.sale.saleRef };
}

/**
 * RT-15 S4: the slip facts of each quoted line — the live sale's line name
 * (made printable) and the contract-priced amount — journaled with the line.
 */
function lineDetails(sale: WireSale, quote: ReturnQuoteView): LineDetail[] {
  const names = new Map(sale.lines.map((l) => [l.lineRef.toLowerCase(), l.lineName]));
  return quote.lines.map((l) => ({
    lineRef: l.lineRef,
    lineName: slipLineName(names.get(l.lineRef.toLowerCase()) ?? ''),
    amountMinor: l.amountMinor,
  }));
}

function sameRef(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

/** RTV-152: this till's sale and the others the store holds with the same number. */
function choices(row: SaleRow, localRef: string, server: readonly StoreSale[]): SaleChoiceView[] {
  const others = server.map((s) => ({ ...s, soldHere: sameRef(s.saleRef, localRef) }));
  if (others.some((s) => s.soldHere)) return others;
  const here = {
    saleRef: localRef,
    soldHere: true,
    terminalLabel: row.terminal_label,
    soldAt: row.finalized_at,
    totalMinor: null,
  };
  return [here, ...others];
}

/** RTV-152: a sale with no local row is journaled under the server's ref. */
function elsewhere(saleNumber: string, saleRef: string): Resolved {
  return { kind: 'ok', target: { row: null, saleId: saleRef, saleNumber, saleRef } };
}

function toSubmitResponse(outcome: DispatchOutcome): ReturnsSubmitResponse {
  // RT-196 S1: a send that left the row unknown names why (never a body).
  const cause = outcome.kind === 'unconfirmed' ? outcome.cause : null;
  const ret = toJournalView(outcome.entry, null, null, cause);
  if (outcome.kind === 'confirmed') return { kind: 'confirmed', ret, replayed: outcome.replayed };
  if (outcome.kind === 'refused') return { kind: 'refused', reason: outcome.reason, ret };
  // `unconfirmed` (answer lost) and `deferred` (not sent: authorization lost
  // right before the send) both leave the journaled return unresolved.
  return { kind: 'unconfirmed', ret };
}

/** A return of this terminal that is still `pending` / `unknown` (resendable). */
function isResendable(entry: JournalEntry): boolean {
  return entry.state === 'pending' || entry.state === 'unknown';
}

/** A return of THIS terminal (tenant, branch and terminal all match the actor's). */
export function isOwnScope(entry: JournalEntry, actor: ReturnActor): boolean {
  const a = entry.scope;
  const b = actor.scope;
  return a.tenantId === b.tenantId && a.branchId === b.branchId && a.terminalId === b.terminalId;
}

/** A refusal decided inside the escalate transaction: it rolls the approval's spend back. */
class EscalateRefusal extends Error {
  constructor(readonly reason: ReturnsRefusalReason) {
    super(reason);
  }
}

class ReturnsService implements ReturnsCoreAPI, ReturnsResendAPI {
  constructor(private readonly deps: ReturnsServiceDeps) {}

  private refuse(actor: ReturnActor, op: Operation, reason: ReturnsRefusalReason, ids: Ids = {}) {
    // Shutdown is not an operator refusal: never audited (the DB may be closed).
    if (reason === 'shutting_down') return SHUTTING_DOWN;
    auditRefusal(this.deps.audit, actor, op, reason, ids);
    return { kind: 'refused', reason } as const;
  }

  /**
   * The choke point after an await: null while the domain runs and the
   * admitted actor is still authorized; else the refusal to return instead
   * (no data) — `shutting_down` first, with no session read, and unaudited
   * (`refuse` never audits it); any other audited.
   */
  private recheckAfterAwait(actor: AuthSnapshot, op: Operation, awaited: Loaded | null = null) {
    const lost = latchedRecheck(this.deps, actor);
    if (lost === null) return null;
    // Already refused for this very reason by an inner re-check (and audited).
    if (awaited?.kind === 'refused' && awaited.reason === lost) return awaited;
    return this.refuse(actor, op, lost, idsOf(awaited));
  }

  /**
   * Gate + capture the authorized actor (flag, session, manager/admin,
   * unlocked). After stop: `shutting_down`, before anything is read.
   */
  private admit(op: Operation): Admitted {
    if (this.deps.isStopped()) return SHUTTING_DOWN;
    const live = this.deps.authorizer.current();
    if (live.kind === 'ok') return { kind: 'ok', actor: live.actor };
    if (live.actor === null) return { kind: 'refused', reason: live.reason };
    return this.refuse(live.actor, op, live.reason);
  }

  /** This till's own sale with the number, when it made one. */
  private findLocal(actor: AuthorizedActor, saleNumber: string): SaleRow | null {
    const { tenantId, branchId, terminalId } = actor.scope;
    return this.deps.sales.findByNumber(saleNumber, {
      tenant_id: tenantId,
      branch_id: branchId,
      terminal_id: terminalId,
    });
  }

  /** Why this till's own record already refuses the sale, or null (D-c, AC3). */
  private localRefusal(actor: AuthorizedActor, row: SaleRow): LocalReturnRefusal | null {
    // RT-741: the shared RT-546 own-sales rule.
    const owner = saleOwnerFilter({ role: actor.role, operator_id: actor.operatorId });
    if (owner !== null && row.selling_operator_id !== owner) return SALE_OWNERSHIP_REFUSAL;
    // RT-530: a live void takes the sale out of the return flow.
    if (this.deps.voids?.blocksReturn(row.sale_id) === true) return 'sale_voided';
    // D-c: a contradicting local tender refuses.
    return localTenderEvidence(row) === 'non_cash' ? 'card_tender_blocked' : null;
  }

  private localRef(actor: AuthorizedActor, row: SaleRow): string | null {
    const { tenantId, branchId } = actor.scope;
    return this.deps.saleRefs.findServerSaleRefBySaleId({ tenantId, branchId }, row.sale_id);
  }

  /** This till's sale as the target, refused by its own record first. */
  private localTarget(actor: AuthSnapshot, op: Operation, row: SaleRow): Resolved {
    const ids: Ids = { saleId: row.sale_id };
    const early = this.localRefusal(actor, row);
    // No sale id on this refusal: the sale may be another operator's (RT-741).
    if (early !== null) return this.refuse(actor, op, early);
    const saleRef = this.localRef(actor, row);
    if (saleRef === null) return this.refuse(actor, op, 'sale_not_synced', ids);
    return {
      kind: 'ok',
      target: { row, saleId: row.sale_id, saleNumber: row.sale_number, saleRef },
    };
  }

  /**
   * Which sale the request means. A sale of this till named by its own ref needs no search; else
   * the store's sales with that number are read (RTV-152), so a sale of another till is found, and
   * a number two tills share is never guessed at: a search that fails refuses.
   *
   * A sale of this till the server has not acknowledged is never searched for: one of the store's
   * rows could be that very sale, and taking it would skip this till's own checks.
   */
  private async resolveTarget(
    actor: AuthSnapshot,
    op: Operation,
    req: ReturnsLookupRequest,
  ): Promise<Resolved> {
    const row = this.findLocal(actor, req.saleNumber);
    const localRef = row === null ? null : this.localRef(actor, row);
    // A number with no business day in it cannot be searched in the store's history.
    const storeSales = saleNumberDayIn(req.saleNumber) === null ? undefined : this.deps.storeSales;
    const asked = req.saleRef ?? null;
    if (row !== null && (storeSales === undefined || localRef === null)) {
      return this.localTarget(actor, op, row);
    }
    if (row !== null && sameRef(asked, localRef)) return this.localTarget(actor, op, row);
    if (storeSales === undefined) return this.refuse(actor, op, 'sale_not_found');
    const found = await storeSales.find(req.saleNumber, actor.envelope);
    // The stop latch and the re-check are the first things run after the await.
    const lost = latchedRecheck(this.deps, actor);
    if (lost !== null) return this.refuse(actor, op, lost);
    if (found.kind === 'unauthorized') return this.refuse(actor, op, 'unauthorized');
    if (found.kind === 'unavailable') return this.refuse(actor, op, 'offline');
    const local = row === null || localRef === null ? null : { row, ref: localRef };
    return this.storeTarget(actor, op, req, { local, server: found.sales });
  }

  /** The answer once the store's sales were read. */
  private storeTarget(
    actor: AuthSnapshot,
    op: Operation,
    req: ReturnsLookupRequest,
    read: { local: { row: SaleRow; ref: string } | null; server: readonly StoreSale[] },
  ): Resolved {
    const { local, server } = read;
    const others = local === null ? server : server.filter((s) => !sameRef(s.saleRef, local.ref));
    const [first, second] = others;
    if (req.saleRef !== undefined) {
      const chosen = others.find((s) => sameRef(s.saleRef, req.saleRef ?? null));
      return chosen === undefined
        ? this.refuse(actor, op, 'sale_not_found')
        : elsewhere(req.saleNumber, chosen.saleRef);
    }
    if (local !== null) {
      return first === undefined
        ? this.localTarget(actor, op, local.row)
        : { kind: 'choose', sales: choices(local.row, local.ref, server) };
    }
    if (first === undefined) return this.refuse(actor, op, 'sale_not_found');
    if (second === undefined) return elsewhere(req.saleNumber, first.saleRef);
    return { kind: 'choose', sales: others.map((s) => ({ ...s, soldHere: false })) };
  }

  /** Which sale, then the live server view (D-a) and its returnability (AC4). */
  private async loadSale(
    actor: AuthSnapshot,
    op: Operation,
    req: ReturnsLookupRequest,
  ): Promise<Loaded> {
    const resolved = await this.resolveTarget(actor, op, req);
    if (resolved.kind !== 'ok') return resolved;
    const { target } = resolved;
    const ids: Ids = { saleId: target.saleId, saleRef: target.saleRef };
    // A5: the GET carries the admitted snapshot's own envelope.
    const read = await this.deps.client.readSale(target.saleRef, actor.envelope);
    // The stop latch and the re-check are the first things run after the
    // await (inside postRead).
    const checked = this.postRead(actor, target, read);
    if (checked.kind === 'refused') return this.refuse(actor, op, checked.reason, ids);
    return { kind: 'ok', sale: { ...target, wire: checked.sale } };
  }

  /**
   * The post-read guard pipeline, in order: the stop latch and the actor's
   * re-authorization (before any branch), map the readSale outcome, then the
   * live-sale checks.
   */
  private postRead(actor: AuthSnapshot, target: Target, read: ReadSaleOutcome): Checked {
    const lost = latchedRecheck(this.deps, actor);
    if (lost !== null) return { kind: 'refused', reason: lost };
    if (read.kind === 'unavailable') return { kind: 'refused', reason: 'offline' };
    if (read.kind === 'refused') return read;
    const reason = this.liveSaleRefusal(target, read.sale);
    return reason === null ? { kind: 'ok', sale: read.sale } : { kind: 'refused', reason };
  }

  /** The live sale is the one asked for (sweep), provably cash (D-c), returnable (AC4). */
  private liveSaleRefusal(target: Target, sale: WireSale): ReturnsRefusalReason | null {
    const expected = {
      saleRef: target.saleRef,
      currencyCode: this.deps.captureCurrencyCode,
      linesJson: target.row === null ? null : target.row.lines_json,
    };
    if (!isExpectedSale(sale, expected)) return 'sale_mismatch';
    // D-c fails closed: cash-refundable only when a source PROVES all-cash. With no local record
    // (another till's sale) that source can only be the server's tenders.
    const local = target.row === null ? [] : [localTenderEvidence(target.row)];
    const tender = cashOnlyVerdict([...local, serverTenderEvidence(sale)]);
    return tender ?? assessSale(sale);
  }

  async lookup(req: ReturnsLookupRequest): Promise<ReturnsLookupResponse> {
    const admitted = this.admit('lookup');
    if (admitted.kind !== 'ok') return admitted;
    const loaded = await this.loadSale(admitted.actor, 'lookup', req);
    const lost = this.recheckAfterAwait(admitted.actor, 'lookup', loaded);
    if (lost !== null) return lost;
    if (loaded.kind !== 'ok') return loaded;
    const { saleId, saleNumber, saleRef, wire } = loaded.sale;
    return {
      kind: 'ok',
      sale: {
        saleId,
        saleNumber,
        saleRef,
        currencyCode: wire.currencyCode,
        lines: viewLines(wire),
      },
    };
  }

  /** Load and price; shared by quote and submit. */
  private async priced(actor: AuthSnapshot, op: Operation, req: ReturnsQuoteRequest) {
    const loaded = await this.loadSale(actor, op, req);
    if (loaded.kind !== 'ok') return loaded;
    const ids: Ids = { saleId: loaded.sale.saleId, saleRef: loaded.sale.saleRef };
    const late = await this.lateCommitRefusal(actor, op, ids);
    if (late !== null) return late;
    const quoted = quoteReturn(loaded.sale.wire, req.lines);
    if (quoted.kind !== 'ok') return this.refuse(actor, op, quoted.reason, ids);
    return { kind: 'ok', sale: loaded.sale, quote: quoted.quote } as const;
  }

  async quote(req: ReturnsQuoteRequest): Promise<ReturnsQuoteResponse> {
    const admitted = this.admit('quote');
    if (admitted.kind !== 'ok') return admitted;
    const priced = await this.priced(admitted.actor, 'quote', req);
    const lost = this.recheckAfterAwait(admitted.actor, 'quote', priced);
    if (lost !== null) return lost;
    if (priced.kind === 'ok') return { kind: 'ok', quote: priced.quote };
    // A quote names its sale (the lookup showed it); a choice here means it did not: look up again.
    return priced.kind === 'choose'
      ? this.refuse(admitted.actor, 'quote', 'invalid_input')
      : priced;
  }

  async submit(req: ReturnsSubmitRequest): Promise<ReturnsSubmitResponse> {
    const admitted = this.admit('submit');
    if (admitted.kind !== 'ok') return { ...admitted, ret: null };
    const { actor } = admitted;
    const originUserId = actor.actorUserId;
    if (originUserId === undefined) {
      return { ...this.refuse(actor, 'submit', 'no_session'), ret: null };
    }
    const priced = await this.priced(actor, 'submit', req);
    // Choke point (a): the first statement after the await — before any
    // branch, early exit or refusal, and so before the journal insert.
    const lost = this.recheckAfterAwait(actor, 'submit', priced);
    if (lost !== null) return { ...lost, ret: null };
    if (priced.kind === 'choose') {
      return { ...this.refuse(actor, 'submit', 'invalid_input'), ret: null };
    }
    if (priced.kind !== 'ok') return { ...priced, ret: null };
    const { saleId, saleRef } = priced.sale;
    // Re-checked synchronously right before the journal insert: a void or a
    // return journaled while the sale was being read wins, with nothing written.
    const conflict = this.journalConflict(saleId, saleRef);
    if (conflict !== null) {
      const ids: Ids = { saleId, saleRef };
      return { ...this.refuse(actor, 'submit', conflict, ids), ret: null };
    }
    const entry = this.journal(actor, originUserId, priced.sale, priced.quote, req.lines);
    // Choke point (b) runs inside the dispatcher, immediately before the POST.
    const outcome = await this.deps.dispatcher.send(entry, 'submit', actor);
    return this.submitResponseFor(actor, outcome);
  }

  /**
   * After the send: answer the admitted actor only if still authorized. If the
   * session changed while the POST was awaited, the outcome is withheld from
   * the new session (`session_changed`, no data). The return itself is already
   * journaled and audited with its true state; an eligible operator sees it via
   * `returns.list` / `returns.resolve`. Not audited as a refusal: nothing was.
   * Stopped while the POST was in flight: `shutting_down` (the return stays
   * journaled; the next start resends it), with no session read.
   */
  private submitResponseFor(actor: AuthSnapshot, outcome: DispatchOutcome) {
    const lost = latchedRecheck(this.deps, actor);
    if (lost === null) return toSubmitResponse(outcome);
    return { kind: 'refused', reason: lost, ret: null } as const;
  }

  /**
   * RT-1553: read each return of this sale the till closed as not recorded. The stop latch and the
   * actor's re-check run first after the await; a late commit (the server has it after all) blocks
   * the sale again. No verdict blocks nothing (the server still bounds a new return, BR-7).
   */
  private async lateCommitRefusal(actor: AuthSnapshot, op: Operation, ids: Ids) {
    if (this.deps.lateCommits === undefined || ids.saleId === undefined) return null;
    const late = await this.deps.lateCommits.checkSale(actor, ids.saleId);
    const lost = latchedRecheck(this.deps, actor);
    if (lost !== null) return this.refuse(actor, op, lost, ids);
    return late ? this.refuse(actor, op, 'unresolved_return_exists', ids) : null;
  }

  /** Why the sale cannot take a new return right now (RT-530 void, AC8 unresolved return). */
  private journalConflict(saleId: string, saleRef: string): ReturnsRefusalReason | null {
    if (this.deps.voids?.blocksReturn(saleId) === true) return 'sale_voided';
    if (this.deps.repo.hasUnresolvedForSale(saleId, saleRef)) return 'unresolved_return_exists';
    return null;
  }

  /**
   * Write the return to the journal — with its `attempted` audit, atomically —
   * before anything is sent (AC8).
   */
  private journal(
    actor: AuthSnapshot,
    originUserId: string,
    sale: LiveSale,
    quote: ReturnQuoteView,
    lines: readonly ReturnLineInput[],
  ) {
    const returnId = this.deps.newReturnId();
    const externalId = this.deps.newExternalId();
    this.deps.repo.insert(
      {
        returnId,
        scope: actor.scope,
        saleId: sale.saleId,
        saleNumber: sale.saleNumber,
        serverSaleRef: sale.saleRef,
        externalId,
        operatorId: actor.operatorId,
        operatorSessionId: actor.operatorSessionId,
        currencyCode: quote.currencyCode,
        quotedTotalMinor: quote.totalMinor,
        requestBodyJson: JSON.stringify(
          buildRecordReturnBody(externalId, quote, this.deps.newAllocationRef?.()),
        ),
        lines: lines.map((l) => ({ lineRef: l.lineRef, quantity: l.quantity })),
        now: this.deps.now(),
      },
      (inserted) => {
        this.deps.audit.attempted(inserted);
        this.deps.recordLineDetails(returnId, lineDetails(sale.wire, quote));
        this.deps.origins.recordOrigin(inserted.returnId, originUserId, inserted.createdAt);
      },
    );
    const entry = this.deps.repo.read(returnId);
    if (entry === null) throw new Error('returns-service: journaled return not found');
    return entry;
  }

  /**
   * RT-196 S1 — resend ONE unresolved return of this terminal, directly (C6):
   * the identical journaled bytes under the same key, through the shared
   * dispatcher (which re-checks the actor right before the POST and confirms
   * only on its own match check). Not delayed by the row's backoff. A return
   * that is already confirmed, paid out or refused is `already_resolved`.
   * `resend_requested` is attributed to the requesting operator, not the one
   * who journaled the row. Like `submit`, the answer is withheld if the
   * session changed while the POST was awaited.
   *
   * Ownership (RT-741 own-sales rule): not applied here, on purpose. The rule
   * narrows a cashier to their own sales, and a cashier never passes `admit`
   * (D-b: manager/admin only, `role_denied`); for a manager or admin the rule is
   * the terminal scope, which `isOwnScope` enforces on the journaled row. This
   * acts on a journal row, not on a sale lookup.
   */
  async resend(req: ReturnsResendRequest): Promise<ReturnsResendResponse> {
    const admitted = this.admit('resend');
    if (admitted.kind !== 'ok') return { ...admitted, ret: null };
    const { actor } = admitted;
    if (!isUuid(req.returnId)) {
      return { ...this.refuse(actor, 'resend', 'invalid_input'), ret: null };
    }
    const ids: Ids = { returnId: req.returnId };
    const entry = this.deps.repo.read(req.returnId);
    if (entry === null || !isOwnScope(entry, actor)) {
      return { ...this.refuse(actor, 'resend', 'return_not_found', ids), ret: null };
    }
    const known: Ids = { ...ids, saleId: entry.saleId, saleRef: entry.serverSaleRef };
    // RT-1498 S4: a closed return is out of the flow for good, and is never sent again.
    if (!isResendable(entry) || isClosedState(this.deps.dispositions.stateOf(entry.returnId))) {
      const refused = this.refuse(actor, 'resend', 'already_resolved', known);
      return { ...refused, ret: this.deps.views([entry])[0] ?? null };
    }
    this.deps.audit.resendRequested(actor, entry);
    const outcome = await this.deps.dispatcher.send(entry, 'resend', actor);
    return this.submitResponseFor(actor, outcome);
  }

  /**
   * RT-1498 S4/S5 — hand ONE unresolved return of this terminal to support, directly (a manager or
   * admin session; the admission gate is `resend`'s). The request names only the return and the
   * approval; the rest is read from the journaled row:
   *   • the return must be unresolved AND sent at least once (`never_sent` otherwise: send it
   *     first; RT-196 c12801 Gap 3) and have no disposition yet (`already_resolved` otherwise);
   *   • the approval is spent INSIDE the transaction that writes the disposition and its audit, so
   *     any refusal rolls the spend back: it is single use, bound to this return and to `escalate`
   *     (`approval_invalid` for another return, the other disposition or a spent one),
   *     bound to the row as it stands (`approval_stale` once it was attempted again), granted to the
   *     live operator as requester by a different manager (four-eyes), and carrying the escalate
   *     reason.
   * Synchronous after admission (no await), so the actor cannot change in between.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- synchronous after admission: no await can change the actor
  async escalate(req: ReturnsEscalateRequest): Promise<ReturnsEscalateResponse> {
    const admitted = this.admit('escalate');
    if (admitted.kind !== 'ok') return { ...admitted, ret: null };
    const refusal = this.escalateRefusal(admitted.actor, req);
    if (refusal !== null) return refusal;
    const ret = this.deps.repo.read(req.returnId);
    return {
      kind: 'escalated',
      ret: ret === null ? null : (this.deps.views([ret])[0] ?? null),
    };
  }

  /** Check, then commit; the refusal to answer (audited), or null once it was written. */
  private escalateRefusal(
    actor: AuthSnapshot,
    req: ReturnsEscalateRequest,
  ): Extract<ReturnsEscalateResponse, { kind: 'refused' }> | null {
    // `shown` is the row of THIS terminal the refusal may show; never another terminal's.
    const refuse = (
      reason: ReturnsRefusalReason,
      ids: Ids = {},
      shown: JournalEntry | null = null,
    ) =>
      ({
        ...this.refuse(actor, 'escalate', reason, ids),
        ret: shown === null ? null : (this.deps.views([shown])[0] ?? null),
      }) as Extract<ReturnsEscalateResponse, { kind: 'refused' }>;
    if (!isUuid(req.returnId) || !isUuid(req.approvalId)) return refuse('invalid_input');
    const entry = this.deps.repo.read(req.returnId);
    if (entry === null || !isOwnScope(entry, actor)) {
      return refuse('return_not_found', { returnId: req.returnId });
    }
    const known: Ids = {
      returnId: entry.returnId,
      saleId: entry.saleId,
      saleRef: entry.serverSaleRef,
    };
    const early = this.escalateStateRefusal(entry);
    if (early !== null) return refuse(early, known, entry);
    try {
      this.deps.transaction(() => {
        this.commitEscalation(actor, req.approvalId.toLowerCase(), entry.returnId);
      });
    } catch (err) {
      if (err instanceof EscalateRefusal) return refuse(err.reason, known, entry);
      throw err;
    }
    return null;
  }

  /**
   * Why this return cannot take a disposition now, or null. This is the ESCALATE rule: any earlier
   * disposition ends it. NOTE for the close slice (RT-1498 review LOW-1): a close must stay allowed
   * from `needs_support` (needs_support -> close, spec 3.4); refuse only an already-closed return.
   */
  private escalateStateRefusal(entry: JournalEntry): ReturnsRefusalReason | null {
    if (!isDisposable(entry)) {
      return entry.state === 'pending' && entry.attemptCount === 0
        ? 'never_sent'
        : 'already_resolved';
    }
    return this.deps.dispositions.stateOf(entry.returnId) === null ? null : 'already_resolved';
  }

  /**
   * INSIDE the transaction, from fresh reads: re-check the state, spend the approval, prove who
   * requested and who approved, then write the disposition and its audit. Throws `EscalateRefusal`
   * (rolling the spend back) for anything that does not hold.
   */
  private commitEscalation(actor: AuthSnapshot, approvalId: string, returnId: string): void {
    const fresh = this.deps.repo.read(returnId);
    if (fresh === null) throw new EscalateRefusal('return_not_found');
    const stateRefusal = this.escalateStateRefusal(fresh);
    if (stateRefusal !== null) throw new EscalateRefusal(stateRefusal);
    const originUserId = this.deps.origins.originUserIdOf(fresh.returnId);
    const approverUserId = this.spendEscalationApproval(actor, approvalId, fresh, originUserId);
    this.deps.dispositions.insert({
      dispositionId: this.deps.newDispositionId(),
      returnId: fresh.returnId,
      kind: 'needs_support',
      verdictSource: 'operator',
      reason: 'operator',
      readVerdictAt: null,
      approvalId,
      actorOperatorId: actor.operatorId,
      createdAt: this.deps.now(),
    });
    this.deps.audit.needsSupport(
      actor,
      {
        return_id: fresh.returnId,
        approval_id: approvalId,
        verdict_source: 'operator',
        reason: 'operator',
        ...(originUserId === null ? { origin_user_unknown: true } : {}),
      },
      approverUserId,
    );
  }

  /**
   * Spend the approval for `fresh` and prove it (the shared `spendResolveApproval`): bound to the
   * escalate reason, granted to THIS operator as requester by a manager who is not them. Returns the
   * approver's `users.id`.
   */
  private spendEscalationApproval(
    actor: AuthSnapshot,
    approvalId: string,
    fresh: JournalEntry,
    originUserId: string | null,
  ): string {
    const spent = spendResolveApproval(
      this.deps.escalation,
      actor,
      approvalId,
      fresh,
      'escalate',
      originUserId,
    );
    if (spent.kind === 'refused') throw new EscalateRefusal(spent.reason);
    return spent.approverUserId;
  }

  async resolve(): Promise<ReturnsResolveResponse> {
    const admitted = this.admit('resolve');
    if (admitted.kind !== 'ok') return admitted;
    const tally = await this.deps.resolver.resolveOnce(admitted.actor);
    return this.recheckAfterAwait(admitted.actor, 'resolve') ?? { kind: 'ok', ...tally };
  }

  list(): Promise<ReturnsListResponse> {
    const admitted = this.admit('list');
    if (admitted.kind !== 'ok') return Promise.resolve(admitted);
    const entries = this.deps.repo.listRecent(admitted.actor.scope, RETURNS_LIST_LIMIT);
    return Promise.resolve({ kind: 'ok', returns: this.deps.views(entries) });
  }
}

export function createReturnsService(deps: ReturnsServiceDeps): ReturnsCoreAPI & ReturnsResendAPI {
  return new ReturnsService(deps);
}
