/**
 * RT-15 S2 — shared types for the cashier return flow (`returns.*` bridge).
 *
 * Money is integer minor units only. Quantities are whole numbers (RT-15 D-e).
 * Nothing here carries the operator envelope, the Idempotency-Key, or a raw
 * server body: those stay in the main process.
 */

/** Durable state of a journaled return (migration 0039). */
export const RETURN_STATES = ['pending', 'confirmed', 'paid_out', 'refused', 'unknown'] as const;
export type ReturnState = (typeof RETURN_STATES)[number];

/**
 * RT-15 S4 — how a confirmed return's cash left the till: `drawer` (the
 * drawer kick reported opened), `manual` (the operator opened the drawer by
 * hand and attested the payout) or, RT-531, `no_drawer` (this terminal has no
 * cash drawer: the kick answered `no_drawer_configured`, so the payout completes
 * without an attestation, and the explicit value is what is recorded).
 */
export const RETURN_PAYOUT_METHODS = ['drawer', 'manual', 'no_drawer'] as const;
export type ReturnPayoutMethod = (typeof RETURN_PAYOUT_METHODS)[number];

/**
 * RT-15 S4 — why the drawer did not open for a payout: the sale drawer's own
 * failure reasons (no drawer configured, the printer's drawer port failed, an
 * OS fault), plus `timeout` when the drawer did not answer in time.
 *
 * RT-531: `no_drawer_configured` is the transport's answer inside the main
 * process, not a failure the renderer is told about: main completes the payout
 * as `no_drawer`. It stays in the closed set because the kick wrapper validates
 * the transport's answer against it.
 */
export const RETURN_DRAWER_FAILURES = [
  'no_drawer_configured',
  'printer_dk_failure',
  'os_error',
  'timeout',
] as const;
export type ReturnDrawerFailure = (typeof RETURN_DRAWER_FAILURES)[number];

/**
 * RT-196 S1 — why one send of a return left it `unknown`. A closed set of
 * codes (never a body, a status text or an envelope): the audit payload and the
 * renderer both carry only these.
 *
 * Deviation from the RT-196 plan §3.7 list (flagged in the S1 report):
 * `no_credential` (the till had no envelope to send with) and
 * `unexpected_status` (any other status: 3xx, 4xx outside the contract) are
 * added so nothing is folded into `server_5xx`.
 */
export const RETURN_UNKNOWN_CAUSES = [
  'timeout',
  'network',
  'server_5xx',
  'rate_limited',
  'pre_replay_401',
  'pre_replay_403',
  'pre_replay_404',
  'confirmation_mismatch',
  'unreadable_body',
  'local_commit_failed',
  'no_credential',
  'unexpected_status',
] as const;
export type ReturnUnknownCause = (typeof RETURN_UNKNOWN_CAUSES)[number];

/**
 * Refusals Backend-Core can answer for `recordReturn` / `readSale`, each kept
 * distinct (AC10). `returns_unavailable` is the contract's non-disclosing 404:
 * the `POS_RETURNS_ENABLED` gate is off, or the sale is unknown in this scope.
 */
export const SERVER_RETURN_REFUSALS = [
  'over_return',
  'already_reversed',
  'conflict',
  'return_tender_mismatch',
  'validation_error',
  'unauthorized',
  'returns_unavailable',
  // RT-196 S1 (OD-196-9): RT-577's 403 — the sale has payer responsibilities,
  // so the ordinary return route refuses it for every operator. Terminal.
  'credit_sale_reversal_restricted',
  // RT-1339 (RT-286 S7, spec 048 OD-10 / OD-11 interim): the returned units would take back more offer
  // discount than they refund, or would change an automatic offer's discount. Backend-Core decides it
  // (422 `error.code`); the till shows it and guides the cashier. Nothing is recorded.
  'promotion_clawback_exceeds_refund',
  'promotion_return_requires_clawback',
] as const;
export type ServerReturnRefusal = (typeof SERVER_RETURN_REFUSALS)[number];

/** Refusals decided on the till before anything is sent. */
export const LOCAL_RETURN_REFUSALS = [
  'feature_disabled',
  'no_session',
  'role_denied',
  'invalid_input',
  'sale_not_found',
  'sale_not_synced',
  'card_tender_blocked',
  'sale_voided',
  'nothing_returnable',
  'line_not_returnable',
  'quantity_out_of_range',
  'amount_not_payable',
  'unresolved_return_exists',
  'offline',
  // Neither the till's tender summary nor the server proves the sale was paid
  // all in cash (D-c fails closed: a tender-unknown sale is not cash-refunded).
  'tender_unknown',
  // The live server sale is not the one asked for (another saleRef, mixed
  // currency, duplicate or foreign lines): fail closed, nothing exposed.
  'sale_mismatch',
  // The authorized manager/admin session ended, locked or switched while a
  // request was awaited; nothing was journaled or sent.
  'session_changed',
  // RT-15 S4 — payout and slip.
  // No return with this id on this terminal.
  'return_not_found',
  // The return is not confirmed by Backend-Core (pending, unknown or refused).
  'not_payable',
  // The cash of this return was already paid out.
  'already_paid_out',
  // A payout of this return was started earlier and not completed: it must be
  // completed (drawer again, or a manual payout), never started afresh.
  'payout_started',
  // Completing a payout that was never started.
  'payout_not_started',
  // A slip exists only for a paid-out return.
  'not_paid_out',
  // The app is quitting; nothing was done (not audited).
  'shutting_down',
  // The last drawer kick of this payout opened the drawer or may have (a
  // timeout, a fault, a crash mid-kick): it is never kicked again; only a
  // manual, attested payout completes it (P1).
  'drawer_retry_unsafe',
  // A drawer kick for this payout is in flight (possibly in another instance
  // of the app): it cannot be completed until that kick is recorded or its
  // lease runs out (Codex P1).
  'drawer_kick_in_progress',
  // Another return's payout is running on this terminal (one cash drawer, one
  // payout at a time): nothing was done; try again once it has finished.
  'another_payout_in_progress',
  // Another step of this payout (e.g. its drawer kick) is running for the same
  // operator: this request was not joined to it; try again once it finished.
  'payout_step_in_progress',
  // The slip's line amounts do not add up to the confirmed refund: no slip is
  // printed (fail closed); the payout itself is unaffected.
  'slip_total_mismatch',
  // RT-196 S1 — a resend of a return that is already confirmed, paid out or refused.
  'already_resolved',
  // RT-1498 S4/S5 (RT-196 c12801 Gap 3) — a return that was never sent cannot be handed to support
  // or have its status read: send it first (a never-sent `pending` row has no attempt to judge).
  'never_sent',
  // RT-1498 S4/S5 — the manager approval of a resolve was not valid for this return and this
  // disposition (expired, spent, another return, or the other disposition), or the row moved since.
  'approval_invalid',
  'approval_stale',
  // RT-1498 close slice — PROPOSED reasons of the status read and the close (RT-196 §3.9): a close
  // within 15 minutes of the last send; a quiet period this POS cannot show has elapsed (restart, a
  // stepped clock); an action on this return, or a send of it, is running; the server did not affirm
  // "not recorded"; the session or device may not read the server's answer now.
  'reconcile_too_soon',
  'quiet_period_unproven',
  'send_in_flight',
  'close_needs_not_recorded',
  'read_unauthorized',
  // RT-1543 follow-up — shift cash-up is on for this till and no shift is open: a NEW payout (a
  // `start` with no claim yet) is refused before anything is claimed, kicked or paid, until a shift
  // is open. A payout already claimed is never refused for it. The same name the void payout uses.
  'payout_no_open_shift',
] as const;
export type LocalReturnRefusal = (typeof LOCAL_RETURN_REFUSALS)[number];

export type ReturnsRefusalReason = ServerReturnRefusal | LocalReturnRefusal;

export interface ReturnsRefused {
  readonly kind: 'refused';
  readonly reason: ReturnsRefusalReason;
}

/** One line the manager asks to return: a server `lineRef` and a whole quantity. */
export interface ReturnLineInput {
  readonly lineRef: string;
  readonly quantity: number;
}

export interface ReturnableLineView {
  readonly lineRef: string;
  readonly lineName: string;
  readonly soldQuantity: number;
  readonly returnedQuantity: number;
  /** Whole quantity still returnable (0 when the sale is voided). */
  readonly returnableQuantity: number;
  /** Null when the unit price is not representable in minor units. */
  readonly unitPriceMinor: number | null;
  /**
   * RT-1339: this line took part in an automatic offer when it was sold: `reward` when it carries the
   * offer's discount (a reward unit), `participant` when it counted toward the offer without one.
   * Absent on a line sold without an offer. Read from the sale's frozen `promotion`; display only.
   */
  readonly offerRole?: 'participant' | 'reward';
}

export interface ReturnableSaleView {
  readonly saleId: string;
  readonly saleNumber: string;
  readonly saleRef: string;
  readonly currencyCode: string;
  readonly lines: readonly ReturnableLineView[];
}

export interface ReturnQuoteLineView {
  readonly lineRef: string;
  readonly quantity: number;
  readonly amountMinor: number;
}

export interface ReturnQuoteView {
  readonly saleRef: string;
  readonly currencyCode: string;
  readonly lines: readonly ReturnQuoteLineView[];
  /** The exact refund the cash tender must equal (contract pricing rule). */
  readonly totalMinor: number;
}

/** RT-15 S4 — the payout of a confirmed return, once one was started. */
export interface ReturnPayoutView {
  readonly startedAt: string;
  /** Null while the payout is started but not completed (e.g. the drawer failed). */
  readonly paidAt: string | null;
  readonly method: ReturnPayoutMethod | null;
  /**
   * What is known about this payout's drawer kick: `none` (never kicked),
   * `failed_before_send` (provably never reached the drawer: may be retried;
   * RT-531: with no drawer configured main completes the payout as `no_drawer`
   * right after, so this stays visible only when that completion was lost),
   * `opened`, or `unknown` (may have opened: complete it manually only).
   */
  readonly kick: ReturnPayoutKick;
  /** How many kicks were sent (each counted before it is sent). */
  readonly kickCount: number;
  /**
   * A kick is in flight: sent, its outcome not recorded, and within its lease
   * as main judged it when the view was made (it may still open the drawer:
   * nothing completes the payout meanwhile, not even a manual payout). Shown
   * as `unknown`; its recorded outcome (or the lease running out) is a newer
   * view.
   */
  readonly kickPending: boolean;
}

export type ReturnPayoutKick = 'none' | 'failed_before_send' | 'opened' | 'unknown';

export interface ReturnJournalView {
  readonly returnId: string;
  readonly saleId: string;
  readonly saleNumber: string;
  readonly state: ReturnState;
  readonly currencyCode: string;
  readonly quotedTotalMinor: number;
  /** Server `returnTotal` in minor units once confirmed; else null. */
  readonly returnTotalMinor: number | null;
  /** Server `returnRef` once confirmed; else null. */
  readonly returnRef: string | null;
  readonly refusalReason: ReturnsRefusalReason | null;
  readonly createdAt: string;
  readonly confirmedAt: string | null;
  readonly lines: readonly { readonly lineRef: string; readonly quantity: number }[];
  /** RT-15 S4: null until a payout of this return is started. */
  readonly payout: ReturnPayoutView | null;
  /** RT-196 S1: how many sends were attempted (each counted before it is sent). */
  readonly attemptCount: number;
  /** RT-196 S1: when the last send was attempted; null if never sent. */
  readonly lastAttemptAt: string | null;
  /**
   * RT-196 S1: why the last send left the return unknown, from the local audit;
   * null once resolved, when never sent, or when no cause was recorded.
   */
  readonly lastCause: ReturnUnknownCause | null;
  /**
   * RT-1498 S4: what was decided about this unresolved return: `needs_support` (handed to support;
   * no automatic resend, the sale stays blocked) or `closed` (the server never recorded it; the
   * sale is free, and it is never sent again). Null when nothing was decided.
   */
  readonly disposition: ReturnDisposition | null;
}

/** RT-1498 S4: a decision about an unresolved return (migration 0070). */
export type ReturnDisposition = 'needs_support' | 'closed';

export interface ReturnsLookupRequest {
  readonly saleNumber: string;
  /**
   * RTV-152: which sale, when the number alone does not say (the manager picked one of several), and
   * on a quote or submit the sale the lookup showed. Main re-reads and checks it; it is never trusted.
   */
  readonly saleRef?: string;
}

export interface ReturnsQuoteRequest extends ReturnsLookupRequest {
  readonly lines: readonly ReturnLineInput[];
}

export type ReturnsSubmitRequest = ReturnsQuoteRequest;

/** RTV-152: one of several sales of the store that carry the same number. */
export interface SaleChoiceView {
  readonly saleRef: string;
  readonly soldHere: boolean;
  /** The till that sold it, when known. */
  readonly terminalLabel: string | null;
  readonly soldAt: string;
  /** Null for a sale the server has not received. */
  readonly totalMinor: number | null;
}

export type ReturnsLookupResponse =
  | { readonly kind: 'ok'; readonly sale: ReturnableSaleView }
  | { readonly kind: 'choose'; readonly sales: readonly SaleChoiceView[] }
  | ReturnsRefused;

export type ReturnsQuoteResponse =
  | { readonly kind: 'ok'; readonly quote: ReturnQuoteView }
  | ReturnsRefused;

/**
 * `confirmed`: Backend-Core answered 201/200 (a replay counts); the refund is
 * payout-ready. `unconfirmed`: the answer was lost (timeout / network / 5xx);
 * the return stays journaled as `unknown` and is NEVER success until resolved.
 */
export type ReturnsSubmitResponse =
  | { readonly kind: 'confirmed'; readonly ret: ReturnJournalView; readonly replayed: boolean }
  | { readonly kind: 'unconfirmed'; readonly ret: ReturnJournalView }
  | {
      readonly kind: 'refused';
      readonly reason: ReturnsRefusalReason;
      /** The journaled return, when the refusal came after journaling. */
      readonly ret: ReturnJournalView | null;
    };

export type ReturnsResolveResponse =
  | {
      readonly kind: 'ok';
      readonly confirmed: number;
      readonly refused: number;
      readonly unresolved: number;
      /**
       * RT-1543: refund executions still waiting to be recorded in Backend-Core (paid-out returns
       * it has not been told about). Not part of the three counts above.
       */
      readonly executionsOpen?: number;
      /**
       * RT-1606: refund executions Backend-Core refused (409/422). Final, so not part of
       * `executionsOpen`; counted so a refusal is not invisible.
       */
      readonly executionsRefused?: number;
    }
  | ReturnsRefused;

/**
 * RT-196 S1 — resend ONE unresolved return. A `returns.resend` bridge member
 * since RT-1498 (the `returns:resend` channel, §A4 record C-1). Same answer
 * shape as `submit`.
 */
export interface ReturnsResendRequest {
  readonly returnId: string;
}

export type ReturnsResendResponse = ReturnsSubmitResponse;

/**
 * RT-1498 S4/S5 — hand ONE unresolved return to support. `approvalId` is the opaque single-use
 * approval (kind `return.resolve_unknown`, bound to this return AND to `escalate`) a different
 * manager granted through `approval.request`; main spends it in the same transaction as the
 * disposition. Nothing else is named: the scope, the operator and the amount come from the row.
 */
export interface ReturnsEscalateRequest {
  readonly returnId: string;
  readonly approvalId: string;
}

export type ReturnsEscalateResponse =
  | { readonly kind: 'escalated'; readonly ret: ReturnJournalView | null }
  | {
      readonly kind: 'refused';
      readonly reason: ReturnsRefusalReason;
      /** The journaled return, when the refusal came after it was found. */
      readonly ret: ReturnJournalView | null;
    };

/**
 * RT-1498 close slice — read the SERVER's verdict on ONE unresolved return (`readReturnStatusByProvenance`,
 * RT-1548) by its provenance. Names only the return; the sale, the provenance and the credential are
 * derived in main from the journaled row. It never sends the return.
 */
export interface ReturnsReadStatusRequest {
  readonly returnId: string;
}

/** Why a status read gave no verdict (a closed set; `unavailable` is the server's 404, never a verdict). */
export type ReturnStatusCause =
  | 'offline'
  | 'unauthorized'
  | 'unavailable'
  | 'server'
  | 'unreadable';

/**
 * Whether the return may be closed now, as one status read saw it. `too_soon`: 15 minutes of elapsed
 * time since the last send are not over (`notBefore` is the earliest instant, ISO-8601). `unproven`:
 * this POS cannot show the elapsed time (it restarted since the last send, or its clock stepped), which
 * counts as not elapsed: resend, then wait. `closed`: the return is already closed.
 */
export type ReturnCloseReadiness =
  | { readonly ready: true }
  | { readonly ready: false; readonly reason: 'too_soon'; readonly notBefore: string }
  | { readonly ready: false; readonly reason: 'unproven' }
  | { readonly ready: false; readonly reason: 'closed' };

/**
 * `not_recorded`: the server affirms no return of this sale has this provenance (it writes a
 * restrict-only hold, so the quiet period can run out). `recorded`: the server has it. `resend`: it
 * matches this return, so «إعادة الإرسال» confirms it; `support`: it does NOT match (or is a credit
 * reversal), so the return was handed to support; `late_commit`: this return was CLOSED and the server
 * has it after all, a mismatch that nothing can pay. `inconclusive`: no verdict, nothing changed.
 */
export type ReturnsReadStatusResponse =
  | {
      readonly kind: 'not_recorded';
      readonly ret: ReturnJournalView | null;
      readonly close: ReturnCloseReadiness;
    }
  | {
      readonly kind: 'recorded';
      readonly ret: ReturnJournalView | null;
      /**
       * `confirmed`: the server recorded THIS return, so the read confirmed it (RT-1498 confirm-by-read;
       * a cash payout may follow). `resend`: a match the read could not apply (the row was no longer
       * open); `support`: a mismatch or credit reversal; `late_commit`: recorded after a close.
       */
      readonly outcome: 'confirmed' | 'resend' | 'support' | 'late_commit';
    }
  | {
      readonly kind: 'inconclusive';
      readonly ret: ReturnJournalView | null;
      readonly cause: ReturnStatusCause;
    }
  | {
      readonly kind: 'refused';
      readonly reason: ReturnsRefusalReason;
      readonly ret: ReturnJournalView | null;
    };

/**
 * RT-1498 close slice — close ONE unresolved return as "not recorded". `approvalId` is the opaque
 * single-use approval (kind `return.resolve_unknown`, bound to this return AND to `close`) a different
 * manager granted through `approval.request`; main spends it in the same transaction as the disposition.
 */
export interface ReturnsCloseRequest {
  readonly returnId: string;
  readonly approvalId: string;
}

export type ReturnsCloseResponse =
  | { readonly kind: 'closed'; readonly ret: ReturnJournalView | null }
  | {
      readonly kind: 'refused';
      readonly reason: ReturnsRefusalReason;
      /** The journaled return, when the refusal came after it was found. */
      readonly ret: ReturnJournalView | null;
    };

export type ReturnsListResponse =
  | { readonly kind: 'ok'; readonly returns: readonly ReturnJournalView[] }
  | ReturnsRefused;

/**
 * RT-15 S4 — what the operator asks of a confirmed return's payout:
 *   • `start`        claim the payout, open the drawer, record it once it opened;
 *   • `retry_drawer` a started payout: open the drawer again, record it once it opened;
 *   • `manual`       a started payout: the operator paid from a drawer opened by
 *                    hand and attests it; recorded without a kick.
 * The amount is never part of the request: main pays the server-confirmed total.
 */
export const RETURN_PAYOUT_ACTIONS = ['start', 'retry_drawer', 'manual'] as const;
export type ReturnPayoutAction = (typeof RETURN_PAYOUT_ACTIONS)[number];

export interface ReturnsPayoutRequest {
  readonly returnId: string;
  readonly action: ReturnPayoutAction;
}

export interface ReturnsReprintRequest {
  readonly returnId: string;
}

export type ReturnSlipStatus = 'printed' | 'failed';

/**
 * `paid_out`: the payout is recorded (once); `slip` says whether the slip
 * printed. `drawer_failed`: the drawer did not open and NOTHING was recorded;
 * the payout stays started. `refused`: nothing was done (`ret` is the return
 * as it now stands, when it may be shown).
 */
export type ReturnsPayoutResponse =
  | {
      readonly kind: 'paid_out';
      readonly ret: ReturnJournalView;
      readonly method: ReturnPayoutMethod;
      readonly slip: ReturnSlipStatus;
    }
  | {
      readonly kind: 'drawer_failed';
      readonly ret: ReturnJournalView;
      readonly reason: ReturnDrawerFailure;
    }
  | {
      readonly kind: 'refused';
      readonly reason: ReturnsRefusalReason;
      readonly ret: ReturnJournalView | null;
    };

export type ReturnsReprintResponse =
  | { readonly kind: 'printed' }
  | { readonly kind: 'print_failed' }
  | ReturnsRefused;

/** The typed `returns.*` preload namespace. Every call is gated in main. */
export interface ReturnsBridgeAPI {
  lookup(req: ReturnsLookupRequest): Promise<ReturnsLookupResponse>;
  quote(req: ReturnsQuoteRequest): Promise<ReturnsQuoteResponse>;
  submit(req: ReturnsSubmitRequest): Promise<ReturnsSubmitResponse>;
  resolve(): Promise<ReturnsResolveResponse>;
  list(): Promise<ReturnsListResponse>;
  /** RT-15 S4: pay out a confirmed return's cash (drawer, then slip). */
  payout(req: ReturnsPayoutRequest): Promise<ReturnsPayoutResponse>;
  /** RT-15 S4: print a paid-out return's slip again, marked as a copy. */
  reprintSlip(req: ReturnsReprintRequest): Promise<ReturnsReprintResponse>;
  /**
   * RT-1498: send ONE unresolved (`pending` / `unknown`) return again: the
   * identical journaled bytes under the same Idempotency-Key. The renderer
   * names only the return id; everything else is derived in main.
   */
  resend(req: ReturnsResendRequest): Promise<ReturnsResendResponse>;
  /**
   * RT-1498 S4/S5: hand ONE unresolved return to support (a `needs_support` disposition): no
   * automatic resend, the sale stays blocked. It spends one manager approval (four-eyes).
   */
  escalate(req: ReturnsEscalateRequest): Promise<ReturnsEscalateResponse>;
  /**
   * RT-1498 close slice: ask the server whether it recorded ONE unresolved return (a read: it sends
   * nothing and never confirms). A manager or admin session; the answer is the server's, never inferred.
   */
  readStatus(req: ReturnsReadStatusRequest): Promise<ReturnsReadStatusResponse>;
  /**
   * RT-1498 close slice: close ONE unresolved return as "not recorded" (a terminal `not_recorded_closed`
   * disposition that frees the sale). Needs a fresh affirmative server verdict, 15 minutes of elapsed
   * time since the last send, and one manager approval (four-eyes).
   */
  close(req: ReturnsCloseRequest): Promise<ReturnsCloseResponse>;
}
