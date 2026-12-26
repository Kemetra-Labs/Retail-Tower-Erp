import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import type { OperatorSessionRecord } from '../operator/session-manager.js';
import {
  authorityClockOf,
  newSaleBlock,
  type NewSaleBlock,
} from '../operator/offline-authority.js';
import type {
  CartCreateRequest,
  CartCreateResponse,
  CartDiscountPlaceholdersAddRequest,
  CartDiscountPlaceholdersAddResponse,
  CartDiscountPlaceholdersRemoveRequest,
  CartDiscountPlaceholdersRemoveResponse,
  CartHandoffRequest,
  CartHandoffResponse,
  CartLinesAddRequest,
  CartLinesAddResponse,
  CartLinesRemoveRequest,
  CartLinesRemoveResponse,
  CartLinesSetNoteRequest,
  CartLinesSetNoteResponse,
  CartLinesUpdateRequest,
  CartLinesUpdateResponse,
  CartReturnToSaleRequest,
  CartReturnToSaleResponse,
  CartPromotionPreviewRequest,
  CartPromotionPreviewResponse,
  CartReturnToSaleEligibilityRequest,
  CartReturnToSaleEligibilityResponse,
  CartSnapshotRequest,
  CartSnapshotResponse,
  CartSubscribeRequest,
  CartSubscribeResponse,
  CartUndoLastRequest,
  CartUndoLastResponse,
  CartVoidRequest,
  CartVoidResponse,
} from '../../shared/cart/bridge-types.js';
import { isOrdinaryReplayOf, planUndo, replayUndo } from './undo-last.js';
import { CartState } from '../../shared/cart/cart-state.js';
import { MAX_SALE_LINES } from '../../shared/cart/limits.js';
import type { CartRefusalReason } from '../../shared/cart/refusal.js';
import { computeLineSubtotal, LineSubtotalError } from './line-subtotal.js';
import { requireOperatorSession } from './require-operator-session.js';
import type { CartLineRow, CartStore, DiscountPlaceholderWrite } from './cart-store.js';
import { manualDiscountApprovalSubject } from './discount-approval.js';
import {
  discountAuditPayload,
  discountOutboxPayload,
  isSameDiscountAddReplay,
  lineHasDiscount,
  type ResolvedDiscountAdd,
} from './manual-discount-policy.js';
import { discountApprovalSubjectRef } from '../../shared/cart/discount-approval.js';
import { AuditEmitter } from '../audit/audit-emitter.js';
import { buildPaymentIntentEnvelope } from './handoff-envelope-builder.js';
import type { PlanLine, PromotionPreview } from '../../shared/offers/types.js';
import { previewCartPromotions } from './promotion-preview.js';
import type { PaymentIntentEnvelope } from '../../shared/cart/handoff-envelope.js';
import type { CartPaymentStatus } from '../payments/repositories/payment-attempts.repository.js';
import type { ReleaseCheckoutPayment } from '../payments/checkout-return-guard.js';
import type { ProductAwarenessFlags } from '../catalogue/product-repo.js';
import type { ManagerApprovalService } from '../operator/manager-approval-service.js';
import type { LinePricing } from '../pricing/price-list.js';
import { joinLinePricing, type CartPricing, type UnitPrice } from './cart-pricing.js';
import {
  ApprovalRefused,
  approvedReasonHolds,
  type CancelPostHandoffRequest,
  computeUpdatedQuantity,
  discountAdded,
  type DiscountAuthority,
  ENVELOPE_BUILD_REFUSAL,
  guardDiscountedQuantity,
  handoffReplayResponse,
  hasStaleLineVersion,
  hasUntrustedDiscountPlaceholder,
  isSameAddPayload,
  isSameCancelReplay,
  isSameReturnReplay,
  lockedCartRefusal,
  type MutableCartContext,
  noteHasForbiddenPattern,
  ownershipRefusal,
  parseEnvelope,
  postHandoffApprovalSubject,
  postHandoffCancelRefusal,
  refuse,
  rendererEnvelope,
  resolveOnLiveLine,
  type ReturnToSaleContext,
  returnToSaleOutboxRow,
  returnToSaleRefusal,
  scrubPayloadForOutbox,
  type StoredCart,
  subtotalOrNull,
  voidRefusal,
} from './cart-bridge-helpers.js';

/**
 * 005-sales-cart S2 — `cart.*` bridge handlers (T025/T026 from S1 +
 * T045–T048 added in S2).
 *
 * Every handler is gated by `requireOperatorSession` as its FIRST trust
 * boundary (AD-1). All cart mutations go through this class.
 *
 * Persistence:
 * - When a `CartStore` is supplied via `deps.cartStore`, the handlers
 *   write to SQLite via the four cart tables (§A2-cleared schema).
 * - When `deps.cartStore` is omitted, the handlers fall back to an
 *   in-memory `Map<cart_id, CartRecord>` — used by S1 unit tests for
 *   pure role-gate coverage. Production wiring (in `src/main/index.ts`)
 *   always supplies a `CartStore`.
 *
 * SECURITY:
 * - `requireOperatorSession` runs first; persistence/business logic
 *   never short-circuits ahead of the gate.
 * - Refusals are generic — no factor-distinguishing detail leaks.
 * - No payload values (note content, attribution identity, secrets)
 *   are logged here.
 * - Q4 merge uniqueness is application-layer only; no SQL UNIQUE.
 */

interface InMemoryCartRecord {
  readonly cart_id: string;
  readonly operator_session_id: string;
  readonly owning_operator_id: string;
  readonly tenant_id: string;
  readonly branch_id: string;
  state: CartState;
}

/**
 * R7 seam — resolve a catalogue item-ref into the snapshot fields
 * cart_lines persists at add-time (FR-011 / FR-013).
 *
 * S2 ships a stubbed default resolver that refuses generically; tests
 * inject a fixture resolver. A production resolver lands when the
 * future item-catalogue feature ships (T053).
 */
export type ItemRefResolver = (item_ref: string) => Promise<
  | { kind: 'ok'; display_name: string; unit_price_minor: number; pricing?: LinePricing }
  | {
      kind: 'refused';
      reason:
        | 'unknown_item'
        | 'disabled'
        | 'no_connection'
        | 'generic'
        | 'no_price'
        | 'pricing_out_of_date';
    }
>;

const DEFAULT_ITEM_REF_RESOLVER: ItemRefResolver = () =>
  Promise.resolve({ kind: 'refused', reason: 'generic' });

export interface CartBridgeHandlersDeps {
  /** Returns the currently-authenticated operator session, or null. */
  getCurrentSession: () => OperatorSessionRecord | null;
  /**
   * #380 (F-007) — returns the pairing row's REAL terminal_id, or null when
   * unpaired. The cart row's `terminal_id` (carts.terminal_id, NOT NULL) is
   * stamped from this, NOT from `session.branch_id` (the retired F-007
   * shortcut). Required so a dropped wiring can't silently revert to the bug
   * (a branch_id fallback would be F-007 in disguise). Sourced in production
   * from `pairingStore.getCurrentTerminalId()` (sync, no token path).
   */
  getTerminalId: () => string | null;
  /**
   * Optional shared state — when set, this instance reuses the cart
   * store of the provided instance. Used by tests that swap sessions
   * mid-test while continuing to operate on the same cart store.
   */
  shareStateWith?: CartBridgeHandlers;
  /** Optional logger. Cart payload values are NEVER logged. */
  logger?: Logger;
  /**
   * Optional DB-backed cart store. When omitted, handlers fall back to
   * the in-memory Map (S1 mode). Production always supplies one.
   */
  cartStore?: CartStore;
  /**
   * Optional R7 seam. When omitted, defaults to a refusing stub.
   * Production wiring + tests inject a real resolver.
   */
  resolveItemRef?: ItemRefResolver;
  /**
   * RT-1178 — the awareness flags of a line's product (`item_ref`) in the
   * cart's tenant, for `snapshot`. Optional so unrelated fixtures construct
   * unchanged; without it (or for an unknown product) a line reports no flags.
   */
  productFlags?: (tenant_id: string, item_ref: string) => ProductAwarenessFlags | null;
  /**
   * RT-1339 (RT-286 S7) — the offers that apply to a cart's live lines now (the Offer Pack and
   * trusted time). Read at handoff, whose result is frozen into the envelope, and by
   * `promotionPreview`. Optional: absent, no offer applies and a sale is what it was before.
   */
  planPromotions?: (lines: readonly PlanLine[]) => PromotionPreview;
  /**
   * RTV-20 — lines under the price list. Optional: absent, every line is priced
   * from the catalogue, as before. Production always supplies it.
   */
  pricing?: CartPricing;
  /** Optional clock for testability. Defaults to `() => new Date()`. */
  clock?: () => Date;
  /**
   * RT-308 — the monotonic clock (ms) for the offline authority bound.
   * Defaults to `performance.now()`.
   */
  monotonicNow?: () => number;

  /**
   * Optional audit emitter. Required for post-handoff cancel audit emission.
   * When omitted, pre-handoff void still works (no audit for cashier_voided).
   */
  auditEmitter?: AuditEmitter;
  /**
   * Where the cart's payment stands (`bindCartPaymentStatus`). A cart row
   * stays `frozen_handed_off` after settlement, so this is how main tells a
   * paid sale from an unpaid handoff: `cancelPostHandoff` refuses unless it
   * is `none`, and `snapshot` reports a settled cart as paid with no
   * envelope. Optional on the type so unrelated fixtures construct
   * unchanged, but both handlers FAIL CLOSED (`not_implemented`) without it,
   * and the production factory requires it.
   */
  cartPaymentStatus?: (cart_id: string) => CartPaymentStatus;
  /**
   * RT-26 — the payments record's verdict for Checkout Back
   * (`bindCheckoutReturnGuard`): refuses on any tender activity or a settled /
   * force-failed payment, and cancels a zero-funds started attempt. Runs inside
   * the cart transaction. Optional on the type so unrelated fixtures construct
   * unchanged; `returnToSale` FAILS CLOSED (`not_implemented`) without it, and
   * the production factory requires it.
   */
  releaseCheckoutPayment?: ReleaseCheckoutPayment;
  /**
   * RT-443 (MA-2) — consumes the manager approval a cashier's post-handoff
   * cancel carries, inside the cancel's own transaction. Without it a cashier's
   * cancel is refused `manager_attribution_required` (a manager or admin
   * cancels directly).
   */
  approvals?: Pick<ManagerApprovalService, 'consume'>;
  /**
   * RT-26 — READ-ONLY twin of `releaseCheckoutPayment`
   * (`bindCheckoutReturnAllowed`): the same payments proof, no writes. Backs
   * `cart.returnToSaleEligibility`, which FAILS CLOSED (`not_implemented`)
   * without it; the production factory requires it.
   */
  checkoutReturnAllowed?: (req: { cart_id: string; handoff_action_id: string }) => boolean;
}

// RT-1227: moved to cart-bridge-helpers.ts; re-exported so post-handoff-approval.ts is unchanged.
export { postHandoffApprovalSubject } from './cart-bridge-helpers.js';

type Resolved = Awaited<ReturnType<ItemRefResolver>>;
type Priced = Omit<Extract<Resolved, { kind: 'ok' }>, 'kind'>;

/**
 * RTV-20: the two price refusals tell the cashier what to do. The bridge contract has no other
 * per-resolver reason; collapse those to generic.
 */
function refuseUnresolved(reason: Extract<Resolved, { kind: 'refused' }>['reason']) {
  const named = reason === 'no_price' || reason === 'pricing_out_of_date';
  return refuse(named ? reason : 'wrong_owner');
}

function unitPriceOf({ unit_price_minor, pricing }: Priced): UnitPrice {
  return { unitPriceMinor: unit_price_minor, ...(pricing === undefined ? {} : { pricing }) };
}

/** A quantity change that passed every check. */
interface LineUpdatePlan extends MutableCartContext {
  readonly kind: 'write';
  readonly line: CartLineRow;
  readonly quantity: number;
  readonly subtotal: number;
}

export class CartBridgeHandlers {
  /** S1 fallback — used only when deps.cartStore is omitted. */
  private readonly inMemCarts: Map<string, InMemoryCartRecord>;
  private readonly deps: CartBridgeHandlersDeps;
  private readonly clock: () => Date;

  constructor(deps: CartBridgeHandlersDeps) {
    this.deps = deps;
    this.inMemCarts = deps.shareStateWith?.inMemCarts ?? new Map<string, InMemoryCartRecord>();
    this.clock = deps.clock ?? ((): Date => new Date());
  }

  /** RT-113 P2 / RT-308 — why this session may not start a new sale, or null. */
  private newSaleBlock(session: OperatorSessionRecord): NewSaleBlock | null {
    return newSaleBlock(session, authorityClockOf(this.clock, this.deps.monotonicNow));
  }

  // ── cart.create ─────────────────────────────────────────────────────

  async create(req: CartCreateRequest): Promise<CartCreateResponse> {
    const gate = requireOperatorSession({
      session: this.deps.getCurrentSession(),
      allowedRoles: ['cashier', 'manager', 'admin'],
    });
    if (gate.kind !== 'ok') return refuse(gate.reason);

    const session = gate.session;

    // RT-113 P2 — a session that lost its authority may finish or void the
    // current sale but must not start a new one. (The safe-point re-check
    // after this call runs at the IPC choke point, `sale-boundary-guard.ts`.)
    // RT-308 — nor may an offline-admitted session past its grant's expiry.
    const blocked = this.newSaleBlock(session);
    if (blocked !== null) return refuse(blocked);

    // #380 (F-007) — resolve the REAL terminal_id before doing any work. An
    // unpaired terminal cannot stamp a cart row (carts.terminal_id is NOT
    // NULL); refuse `no_session` consistently with the payments/sales adapters
    // (which return a null session on unpaired) rather than persist a wrong
    // (branch_id) or null terminal_id.
    const terminal_id = this.deps.getTerminalId();
    if (terminal_id === null) return refuse('no_session');

    // Idempotency: replay-safe when a CartStore is wired.
    if (this.deps.cartStore !== undefined) {
      const existing = this.deps.cartStore.getOutboxRow(req.idempotency_key);
      if (existing !== undefined) {
        if (existing.action_kind !== 'cart.create') {
          return refuse('idempotency_payload_mismatch');
        }
        return Promise.resolve({ kind: 'ok', cart_id: existing.cart_id });
      }
    }

    const cart_id = randomUUID();
    const now = this.clock().toISOString();

    if (this.deps.cartStore !== undefined) {
      this.deps.cartStore.insertCartAndOutbox(
        {
          cart_id,
          tenant_id: session.tenant_id,
          branch_id: session.branch_id,
          // #380 (F-007) — the pairing row's REAL terminal_id, NOT
          // session.branch_id. Stamped for audit fidelity (cart events write
          // it into audit_events.originating_terminal_id, alongside the
          // payment events which now use the same value).
          terminal_id,
          owning_operator_id: session.operator_id,
          operator_session_id: session.id,
          state: CartState.empty,
          created_at: now,
          last_action_id: req.idempotency_key,
        },
        {
          action_id: req.idempotency_key,
          cart_id,
          line_id: null,
          action_kind: 'cart.create',
          acting_operator_id: session.operator_id,
          attribution_operator_id: null,
          operator_session_id: session.id,
          payload_json: JSON.stringify({}),
          applied_at: now,
        },
      );
    } else {
      this.inMemCarts.set(cart_id, {
        cart_id,
        operator_session_id: session.id,
        owning_operator_id: session.operator_id,
        tenant_id: session.tenant_id,
        branch_id: session.branch_id,
        state: CartState.empty,
      });
    }

    this.deps.logger?.info({ event: 'cart.create.ok', cart_id }, 'cart.create');
    return Promise.resolve({ kind: 'ok', cart_id });
  }

  // ── cart.lines.add ──────────────────────────────────────────────────

  async linesAdd(req: CartLinesAddRequest): Promise<CartLinesAddResponse> {
    const gated = this.resolveMutableCart(req.cart_id);
    if (gated.kind !== 'ok') return gated;
    const { store } = gated;

    // Idempotency: replay-safe.
    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) return this.replayLinesAdd(req, store, replay);

    if (!Number.isInteger(req.quantity) || req.quantity <= 0) {
      return refuse('not_implemented'); // generic-refusal posture; bridge contract has no 'invalid_quantity' reason
    }

    // R7 seam — resolve item_ref to display_name + unit_price_minor snapshot.
    const resolver = this.deps.resolveItemRef ?? DEFAULT_ITEM_REF_RESOLVER;
    const resolved = await resolver(req.item_ref);

    // Everything from here on is synchronous: re-prove what the await may
    // have changed before writing.
    const afterResolve = this.recheckAfterResolve(req, gated);
    if (afterResolve !== null) return afterResolve;

    if (resolved.kind !== 'ok') return refuseUnresolved(resolved.reason);

    // RT-113 P2 — while the session is latched, an EMPTY cart is a safe point,
    // not the start of a new sale: refuse. The current non-empty sale may grow.
    // Checked AFTER the lookup await (the heartbeat may latch the session
    // during it) and before the synchronous write below. RT-308: the same for
    // an offline-admitted session past its grant's expiry.
    const blocked = this.newSaleBlock(gated.session);
    if (blocked !== null && store.getActiveLines(req.cart_id).length === 0) {
      return refuse(blocked);
    }

    // Q4 merge path — application-layer uniqueness on (cart_id, item_ref) among active lines.
    // RTV-20: under the price list only at the same price, so a unit scanned after a change is a new line.
    const existing = this.lineToJoin(req, store, resolved);
    const now = this.clock().toISOString();

    const added =
      existing === undefined
        ? this.insertNewLine(req, gated, resolved, now)
        : this.mergeLineOnAdd(req, gated, { existing, pricing: resolved.pricing }, now);
    return this.withUnsellable(gated, added);
  }

  private lineToJoin(
    req: CartLinesAddRequest,
    store: CartStore,
    resolved: Priced,
  ): CartLineRow | undefined {
    const { pricing } = this.deps;
    if (pricing === undefined) return store.findActiveLineByItemRef(req.cart_id, req.item_ref);
    return pricing.lineToJoin(
      store.getActiveLines(req.cart_id),
      req.item_ref,
      unitPriceOf(resolved),
    );
  }

  /** RTV-20 (spec 043 §8.2) — each scan also names the lines that can no longer be sold. */
  private withUnsellable(
    ctx: MutableCartContext,
    added: CartLinesAddResponse,
  ): CartLinesAddResponse {
    if (added.kind !== 'ok') return added;
    const lines = this.unsellableLines(ctx.store, ctx.cart);
    return lines.length === 0 ? added : { ...added, unsellable_line_ids: lines };
  }

  private unsellableLines(store: CartStore, cart: StoredCart): readonly string[] {
    return this.deps.pricing?.unsellable(cart.tenant_id, store.getActiveLines(cart.cart_id)) ?? [];
  }

  /** Replay path for linesAdd — returns the previously-applied result. */
  private replayLinesAdd(
    req: CartLinesAddRequest,
    store: CartStore,
    replay: NonNullable<ReturnType<CartStore['getOutboxRow']>>,
  ): CartLinesAddResponse {
    if (replay.action_kind !== 'cart.line.add' && replay.action_kind !== 'cart.line.merge') {
      return refuse('idempotency_payload_mismatch');
    }
    // FR-018 (0009): the same key with a different payload is refused, never
    // answered with the original action's result.
    if (!isSameAddPayload(req, replay)) return refuse('idempotency_payload_mismatch');
    const replayLineId = replay.line_id;
    if (replayLineId === null) return refuse('idempotency_payload_mismatch');
    const replayLine = store.getLine(req.cart_id, replayLineId);
    if (replayLine === undefined) return refuse('idempotency_payload_mismatch');
    return {
      kind: 'ok',
      line_id: replayLineId,
      merged: replay.action_kind === 'cart.line.merge',
      version: replayLine.version,
      display_name: replayLine.display_name,
      unit_price_minor: replayLine.unit_price_minor,
      line_subtotal_minor: replayLine.line_subtotal_minor,
      quantity: replayLine.quantity,
    };
  }

  /** Q4 merge path — add quantity onto the existing active line for the item_ref. */
  private mergeLineOnAdd(
    req: CartLinesAddRequest,
    ctx: MutableCartContext,
    join: { existing: CartLineRow; pricing: LinePricing | undefined },
    now: string,
  ): CartLinesAddResponse {
    const { existing } = join;
    // RT-854 (OD-28-7): a re-scan would change a discounted line's quantity.
    if (lineHasDiscount(ctx.store, req.cart_id, existing.line_id)) return refuse('line_discounted');
    const newQuantity = existing.quantity + req.quantity;
    let newSubtotal: number;
    try {
      newSubtotal = computeLineSubtotal(newQuantity, existing.unit_price_minor);
    } catch (err) {
      if (err instanceof LineSubtotalError) return refuse('not_implemented');
      throw err;
    }
    // RT-347: a handoff or void may have committed during the resolver await.
    const merged = ctx.store.mergeLineAndOutbox(
      {
        line_id: existing.line_id,
        quantity: newQuantity,
        line_subtotal_minor: newSubtotal,
        last_action_id: req.idempotency_key,
        updated_at: now,
      },
      {
        action_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id: existing.line_id,
        action_kind: 'cart.line.merge',
        acting_operator_id: ctx.session.operator_id,
        attribution_operator_id: null,
        operator_session_id: ctx.session.id,
        payload_json: JSON.stringify(
          scrubPayloadForOutbox({
            item_ref: req.item_ref,
            quantity_added: req.quantity,
          }),
        ),
        applied_at: now,
      },
      () => {
        this.joinPricing(existing.line_id, join.pricing);
      },
    );
    if (!merged) return refuse('frozen');
    return {
      kind: 'ok',
      line_id: existing.line_id,
      merged: true,
      version: existing.version + 1,
      display_name: existing.display_name,
      unit_price_minor: existing.unit_price_minor,
      line_subtotal_minor: newSubtotal,
      quantity: newQuantity,
    };
  }

  /** RTV-20 — keep the least trusted record of the units a line now holds. */
  private joinPricing(line_id: string, added: LinePricing | undefined): void {
    const { pricing } = this.deps;
    const before = pricing?.pricingOf(line_id) ?? null;
    if (added !== undefined && before !== null) {
      pricing?.record(line_id, joinLinePricing(before, added));
    }
  }

  /** New-line path for linesAdd. */
  private insertNewLine(
    req: CartLinesAddRequest,
    ctx: MutableCartContext,
    resolved: Priced,
    now: string,
  ): CartLinesAddResponse {
    // RT-1052: never build a sale Backend-Core would refuse at sync (capture `lines` maxItems).
    if (ctx.store.getActiveLines(req.cart_id).length >= MAX_SALE_LINES) return refuse('line_limit');
    let subtotal: number;
    try {
      subtotal = computeLineSubtotal(req.quantity, resolved.unit_price_minor);
    } catch (err) {
      if (err instanceof LineSubtotalError) return refuse('not_implemented');
      /* v8 ignore next */
      throw err;
    }
    const line_id = randomUUID();
    // RT-347: a handoff or void may have committed during the resolver await.
    const inserted = ctx.store.insertLineAndOutbox(
      {
        line_id,
        cart_id: req.cart_id,
        item_ref: req.item_ref,
        display_name: resolved.display_name,
        quantity: req.quantity,
        unit_price_minor: resolved.unit_price_minor,
        line_subtotal_minor: subtotal,
        note: null,
        last_action_id: req.idempotency_key,
        created_at: now,
      },
      {
        action_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id,
        action_kind: 'cart.line.add',
        acting_operator_id: ctx.session.operator_id,
        attribution_operator_id: null,
        operator_session_id: ctx.session.id,
        payload_json: JSON.stringify(
          scrubPayloadForOutbox({ item_ref: req.item_ref, quantity: req.quantity }),
        ),
        applied_at: now,
      },
      () => {
        if (resolved.pricing !== undefined) this.deps.pricing?.record(line_id, resolved.pricing);
      },
    );
    if (!inserted) return refuse('frozen');
    return {
      kind: 'ok',
      line_id,
      merged: false,
      version: 1,
      display_name: resolved.display_name,
      unit_price_minor: resolved.unit_price_minor,
      line_subtotal_minor: subtotal,
      quantity: req.quantity,
    };
  }

  // ── cart.lines.update ───────────────────────────────────────────────

  async linesUpdate(req: CartLinesUpdateRequest): Promise<CartLinesUpdateResponse> {
    const plan = this.planLineUpdate(req);
    if (plan.kind === 'answered') return plan.response;
    const { cart, line } = plan;
    const { pricing } = this.deps;
    const raises = plan.quantity > line.quantity;
    if (!raises || pricing?.isPriceListLine(cart.tenant_id, line) !== true) {
      return this.writeLineUpdate(req, plan);
    }

    // RTV-20: more units are sold at the price in effect now, so they are resolved like a scan.
    const resolver = this.deps.resolveItemRef ?? DEFAULT_ITEM_REF_RESOLVER;
    const resolved = await resolver(line.item_ref);
    // The wait may have changed everything: a sign-out, a handoff, another edit, the price list.
    if (!this.isSessionStillLive(plan.session)) return refuse('no_session');
    const again = this.planLineUpdate(req);
    if (again.kind === 'answered') return again.response;
    if (resolved.kind !== 'ok') return refuseUnresolved(resolved.reason);
    const joined = pricing.raise(again.line, unitPriceOf(resolved));
    if (joined === null) return refuse('price_changed');
    return this.writeLineUpdate(req, again, () => {
      pricing.record(again.line.line_id, joined);
    });
  }

  /** Every check of `cart.lines.update`, up to the write. A removal is carried out here. */
  private planLineUpdate(
    req: CartLinesUpdateRequest,
  ): { kind: 'answered'; response: CartLinesUpdateResponse } | LineUpdatePlan {
    const answered = (
      response: CartLinesUpdateResponse,
    ): { kind: 'answered'; response: CartLinesUpdateResponse } => ({ kind: 'answered', response });
    const gated = this.resolveMutableCart(req.cart_id);
    if (gated.kind !== 'ok') return answered(gated);
    const { session, store, cart } = gated;

    // Idempotency replay (mirrors linesAdd).
    const replayed = this.lineUpdateReplay(store, req);
    if (replayed !== undefined) return answered(replayed);

    const line = store.getLine(req.cart_id, req.line_id);
    if (line === undefined) return answered(refuse('wrong_owner'));
    if (line.removed_at !== null) return answered(refuse('wrong_owner'));
    if (line.version !== req.version) return answered(refuse('stale_version'));

    const qty = guardDiscountedQuantity(store, req, computeUpdatedQuantity(req, line.quantity));
    if (qty.kind === 'refused') return answered(qty);
    if (qty.kind === 'remove') {
      // set(0) / decrement-past-zero → delegate to remove (FR-016).
      const r = this.removeLineInternal(req, session);
      return answered(r.kind === 'ok' ? { kind: 'ok', version: line.version + 1 } : r);
    }

    const subtotal = subtotalOrNull(qty.newQuantity, line.unit_price_minor);
    if (subtotal === null) return answered(refuse('stale_version'));
    return { kind: 'write', session, store, cart, line, quantity: qty.newQuantity, subtotal };
  }

  private writeLineUpdate(
    req: CartLinesUpdateRequest,
    plan: LineUpdatePlan,
    onWritten?: () => void,
  ): CartLinesUpdateResponse {
    const { session, store, line, quantity, subtotal } = plan;
    const now = this.clock().toISOString();
    store.updateLineQuantityAndOutbox(
      {
        line_id: req.line_id,
        quantity,
        line_subtotal_minor: subtotal,
        last_action_id: req.idempotency_key,
        updated_at: now,
      },
      {
        action_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id: req.line_id,
        action_kind: 'cart.line.update',
        acting_operator_id: session.operator_id,
        attribution_operator_id: null,
        operator_session_id: session.id,
        payload_json: JSON.stringify(scrubPayloadForOutbox({ op: req.op, new_quantity: quantity })),
        applied_at: now,
      },
      onWritten,
    );
    return { kind: 'ok', version: line.version + 1 };
  }

  /** The answer to a replayed `cart.lines.update` key, or `undefined` when the key is new. */
  private lineUpdateReplay(
    store: CartStore,
    req: CartLinesUpdateRequest,
  ): CartLinesUpdateResponse | undefined {
    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay === undefined) return undefined;
    if (!isOrdinaryReplayOf(replay, ['cart.line.update', 'cart.line.remove'])) {
      return refuse('idempotency_payload_mismatch');
    }
    const replayLine = store.getLine(req.cart_id, req.line_id);
    if (replayLine === undefined) return refuse('idempotency_payload_mismatch');
    return { kind: 'ok', version: replayLine.version };
  }

  // ── cart.lines.remove ───────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/require-await
  async linesRemove(req: CartLinesRemoveRequest): Promise<CartLinesRemoveResponse> {
    const gated = this.resolveMutableCart(req.cart_id);
    if (gated.kind !== 'ok') return gated;
    return this.removeLineInternal(req, gated.session);
  }

  private removeLineInternal(
    keys: { cart_id: string; line_id: string; version: number; idempotency_key: string },
    session: OperatorSessionRecord,
  ): { kind: 'ok' } | { kind: 'refused'; reason: CartRefusalReason } {
    const store = this.deps.cartStore;
    if (store === undefined) return refuse('not_implemented');

    const replay = store.getOutboxRow(keys.idempotency_key);
    if (replay !== undefined) {
      if (!isOrdinaryReplayOf(replay, ['cart.line.remove'])) {
        return refuse('idempotency_payload_mismatch');
      }
      return { kind: 'ok' };
    }

    const line = store.getLine(keys.cart_id, keys.line_id);
    if (line === undefined) return refuse('wrong_owner');
    if (line.removed_at !== null) {
      // Replay-equivalent: line already removed; idempotent no-op.
      return { kind: 'ok' };
    }
    if (line.version !== keys.version) return refuse('stale_version');

    const now = this.clock().toISOString();
    store.softRemoveLineAndOutbox(
      {
        line_id: keys.line_id,
        removed_at: now,
        last_action_id: keys.idempotency_key,
      },
      {
        action_id: keys.idempotency_key,
        cart_id: keys.cart_id,
        line_id: keys.line_id,
        action_kind: 'cart.line.remove',
        acting_operator_id: session.operator_id,
        attribution_operator_id: null,
        operator_session_id: session.id,
        payload_json: JSON.stringify({}),
        applied_at: now,
      },
    );
    return { kind: 'ok' };
  }

  // ── cart.undoLast (RT-254, contract RT-245) ─────────────────────────
  //
  // Order is load-bearing: authorization (session, ownership, tenant, mutable
  // state) → replay of THIS Undo key (before eligibility, so a lost response
  // replays even though the Undo is now the cart's last action) → main-owned
  // eligibility + inverse → one conditional transaction. No audit event.

  // eslint-disable-next-line @typescript-eslint/require-await
  async undoLast(req: CartUndoLastRequest): Promise<CartUndoLastResponse> {
    const gated = this.resolveMutableCart(req.cart_id);
    if (gated.kind !== 'ok') return gated;
    const { session, store, cart } = gated;

    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) return replayUndo(req, replay);

    const plan = planUndo(
      store,
      cart,
      req,
      (line) => this.deps.pricing?.isPriceListLine(cart.tenant_id, line) === true,
    );
    if (plan.kind !== 'ok') return plan;

    // RT-113 P2 — same safe-point rule as `linesAdd`: a latched session (or,
    // RT-308, an expired offline one) may not bring an emptied cart back.
    const blocked = this.newSaleBlock(session);
    if (
      plan.effect === 'restored' &&
      blocked !== null &&
      store.getActiveLines(req.cart_id).length === 0
    ) {
      return refuse(blocked);
    }

    const now = this.clock().toISOString();
    const applied = store.undoLastActionAndOutbox(
      {
        cart_id: req.cart_id,
        line_id: plan.line.line_id,
        target_action_id: req.target_action_id,
        expected_line_version: plan.line.version,
        inverse: plan.inverse,
        now,
      },
      {
        action_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id: plan.line.line_id,
        action_kind: plan.outboxKind,
        acting_operator_id: session.operator_id,
        attribution_operator_id: null,
        operator_session_id: session.id,
        payload_json: JSON.stringify(scrubPayloadForOutbox(plan.payload)),
        applied_at: now,
      },
    );
    if (!applied) return refuse('undo_not_available');

    this.deps.logger?.info(
      { event: 'cart.undo_last.ok', cart_id: req.cart_id, effect: plan.effect },
      'cart.undoLast',
    );
    return {
      kind: 'ok',
      effect: plan.effect,
      line_id: plan.line.line_id,
      version: plan.line.version + 1,
    };
  }

  // ── cart.lines.setNote ──────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/require-await
  async linesSetNote(req: CartLinesSetNoteRequest): Promise<CartLinesSetNoteResponse> {
    const gated = this.resolveMutableCart(req.cart_id);
    if (gated.kind !== 'ok') return gated;
    const { session, store } = gated;

    // Idempotency replay.
    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) {
      if (replay.action_kind !== 'cart.line.note_set')
        return refuse('idempotency_payload_mismatch');
      const replayLine = store.getLine(req.cart_id, req.line_id);
      if (replayLine === undefined) return refuse('idempotency_payload_mismatch');
      return { kind: 'ok', version: replayLine.version };
    }

    // Length cap (Q1: ≤200 chars). Partial overwrite is forbidden — full
    // replacement only. Bridge enforces; column is intentionally permissive.
    if (req.note !== null && req.note.length > 200) {
      return refuse('note_too_long');
    }

    // Forbidden-pattern check.
    if (req.note !== null && noteHasForbiddenPattern(req.note)) {
      return refuse('note_forbidden_pattern');
    }

    const line = store.getLine(req.cart_id, req.line_id);
    if (line === undefined) return refuse('wrong_owner');
    if (line.removed_at !== null) return refuse('wrong_owner');
    if (line.version !== req.version) return refuse('stale_version');

    const now = this.clock().toISOString();
    store.setLineNoteAndOutbox(
      {
        line_id: req.line_id,
        note: req.note,
        last_action_id: req.idempotency_key,
        updated_at: now,
      },
      {
        action_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id: req.line_id,
        action_kind: 'cart.line.note_set',
        acting_operator_id: session.operator_id,
        attribution_operator_id: null,
        operator_session_id: session.id,
        // NOTE: bridge MUST NOT echo the note value into payload_json.
        // The redaction set (T054) is the load-bearing layer; here we
        // intentionally store only the length, never the content.
        payload_json: JSON.stringify({ note_length: req.note?.length ?? 0 }),
        applied_at: now,
      },
    );
    return { kind: 'ok', version: line.version + 1 };
  }

  // ── cart.discountPlaceholders.* ─────────────────────────────────────

  /**
   * RT-608 (RT-28, spec 005 FR-023 revised) — every manual discount needs
   * manager authority; there is no threshold and no cashier-only path.
   * RT-854 (RT-699 I1, doc 28 §3, §4) — and it now carries a value.
   *
   * 1. The shared mutable-cart gate.
   * 2. The idempotency replay check FIRST: an exact replay (same line, token
   *    and — when restated — reason) returns the original outcome and never
   *    re-validates or re-consumes its approval.
   * 3. A manager / admin session applies directly and is the approver (D2).
   *    A cashier must carry an `approval_id` (`manager_attribution_required`
   *    otherwise); any renderer-supplied approver id is ignored (C10).
   * 4. The line must be a live line of this cart (`wrong_owner`).
   * 5. RT-854: the canonical token, its amount on the line gross and the
   *    reason (`invalid_payload`); one discount per line
   *    (`discount_already_applied`). Main computes the amount; the renderer
   *    never sends one.
   * 6. ONE transaction: the cashier's `cart.discount.manual` approval is
   *    consumed against the cart, line and amount as they stand now
   *    (`approval_invalid` / `approval_stale` roll everything back, as does a
   *    restated reason that is not the approval's), then the outbox row, the
   *    placeholder (`requires_manager_attribution = 1`, the approver as
   *    `attribution_operator_id`) and the `cart.discount.manager_authorized`
   *    audit event.
   */
  // eslint-disable-next-line @typescript-eslint/require-await
  async discountPlaceholdersAdd(
    req: CartDiscountPlaceholdersAddRequest,
  ): Promise<CartDiscountPlaceholdersAddResponse> {
    const gated = this.resolveMutableCart(req.cart_id);
    if (gated.kind !== 'ok') return gated;
    const { session, store, cart } = gated;

    const isManager = session.role === 'manager' || session.role === 'admin';
    // Idempotency: the idempotency_key doubles as placeholder_id.
    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) {
      const placeholder = store.getDiscountPlaceholder(req.idempotency_key);
      return isSameDiscountAddReplay(replay, placeholder, req, isManager)
        ? discountAdded(req.idempotency_key)
        : refuse('idempotency_payload_mismatch');
    }

    if (!isManager && (this.deps.approvals === undefined || req.approval_id === undefined)) {
      return refuse('manager_attribution_required');
    }
    const resolved = resolveOnLiveLine(store, req, isManager);
    if ('refusal' in resolved) return refuse(resolved.refusal);

    try {
      store.insertDiscountPlaceholderAndOutbox(() =>
        this.authorizedDiscountWrite({ store, cart, session, req, isManager, resolved }),
      );
    } catch (err) {
      // The approval did not hold; the transaction rolled back.
      if (err instanceof ApprovalRefused) return refuse(err.reason);
      throw err;
    }
    return discountAdded(req.idempotency_key);
  }

  /**
   * Inside the add's transaction: the approver (the consumed approval's, or
   * the manager session's own) and the rows naming it. A refused approval
   * throws `ApprovalRefused`, rolling the add back.
   */
  private authorizedDiscountWrite(ctx: {
    store: CartStore;
    cart: StoredCart;
    session: OperatorSessionRecord;
    req: CartDiscountPlaceholdersAddRequest;
    isManager: boolean;
    resolved: ResolvedDiscountAdd;
  }): DiscountPlaceholderWrite {
    const { store, cart, session, req, isManager, resolved } = ctx;
    const authority = this.discountAuthority({ store, session, req, isManager, resolved });
    const now = this.clock().toISOString();
    const event_id = randomUUID();
    return {
      placeholder: {
        placeholder_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id: req.line_id,
        placeholder_kind: req.placeholder_kind,
        requires_manager_attribution: 1,
        attribution_operator_id: authority.approver,
        created_at: now,
      },
      outbox: {
        action_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id: req.line_id,
        action_kind: 'cart.discount_placeholder.add',
        acting_operator_id: session.operator_id,
        attribution_operator_id: authority.approver,
        operator_session_id: session.id,
        payload_json: JSON.stringify(discountOutboxPayload(req, authority.reasonCode)),
        applied_at: now,
      },
      onInserted: () => {
        this.deps.auditEmitter?.emit({
          event_id,
          tenant_id: cart.tenant_id,
          branch_id: cart.branch_id,
          originating_terminal_id: cart.terminal_id,
          acting_operator_id: session.operator_id,
          session_id: session.id,
          shift_id: null,
          action_category: 'cart.discount.manager_authorized',
          created_at: now,
          approving_supervisor_id: authority.approver,
          payload: {
            ...discountAuditPayload({
              req,
              resolved,
              approvalId: authority.approvalId,
              reasonCode: authority.reasonCode,
              approverRole: authority.approverRole,
            }),
          },
        });
      },
    };
  }

  /**
   * Who authorises this discount. A manager / admin session is its own
   * approver (D2), by `users.id` when known, with its role and the reason it
   * stated. A cashier's approval is consumed against the cart, line and
   * computed amount as read now, inside the transaction; the reason is the
   * approval's, and a restated one must equal it; the role (RT-861) is the
   * approval's, when it holds one.
   */
  private discountAuthority(ctx: {
    store: CartStore;
    session: OperatorSessionRecord;
    req: CartDiscountPlaceholdersAddRequest;
    isManager: boolean;
    resolved: ResolvedDiscountAdd;
  }): DiscountAuthority {
    const { store, session, req, isManager, resolved } = ctx;
    if (isManager) {
      return {
        approver: session.manager_user_id?.toLowerCase() ?? session.operator_id,
        reasonCode: resolved.reasonCode,
        approverRole: session.role === 'admin' ? 'admin' : 'manager',
      };
    }
    return this.consumeDiscountApproval(store, session, req, resolved);
  }

  /** The cashier path: the approval consumed in the add's transaction, its reason holding. */
  private consumeDiscountApproval(
    store: CartStore,
    session: OperatorSessionRecord,
    req: CartDiscountPlaceholdersAddRequest,
    resolved: ResolvedDiscountAdd,
  ): DiscountAuthority {
    const approvals = this.deps.approvals;
    const approvalId = req.approval_id;
    if (approvals === undefined || approvalId === undefined) {
      throw new ApprovalRefused('approval_invalid');
    }
    const consumed = approvals.consume({
      approvalId,
      actionKind: 'cart.discount.manual',
      subjectRef: discountApprovalSubjectRef(req),
      subject: manualDiscountApprovalSubject(
        store.getCart(req.cart_id),
        store.getLine(req.cart_id, req.line_id),
        req.placeholder_kind,
        session,
      ) ?? { version: '', amountMinor: null },
      session,
    });
    if (consumed.kind === 'refused') throw new ApprovalRefused(consumed.reason);
    const { reasonCode } = consumed;
    if (!approvedReasonHolds(reasonCode, resolved.reasonCode)) {
      throw new ApprovalRefused('approval_invalid');
    }
    return {
      approver: consumed.approverUserId,
      approvalId,
      reasonCode,
      // RT-861: the approver's role as the approval recorded it.
      approverRole: consumed.approverRole,
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async discountPlaceholdersRemove(
    req: CartDiscountPlaceholdersRemoveRequest,
  ): Promise<CartDiscountPlaceholdersRemoveResponse> {
    const gated = this.resolveMutableCart(req.cart_id);
    if (gated.kind !== 'ok') return gated;
    const { session, store } = gated;

    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) {
      if (replay.action_kind !== 'cart.discount_placeholder.remove')
        return refuse('idempotency_payload_mismatch');
      return { kind: 'ok' };
    }

    // A placeholder of another cart is refused like a missing one (RT-615).
    const placeholder = store.getDiscountPlaceholder(req.placeholder_id);
    if (placeholder?.cart_id !== req.cart_id) return refuse('wrong_owner');

    const now = this.clock().toISOString();
    store.removeDiscountPlaceholderAndOutbox(req.placeholder_id, {
      action_id: req.idempotency_key,
      cart_id: req.cart_id,
      line_id: placeholder.line_id,
      action_kind: 'cart.discount_placeholder.remove',
      acting_operator_id: session.operator_id,
      attribution_operator_id: null,
      operator_session_id: session.id,
      payload_json: JSON.stringify({ cart_id: req.cart_id, placeholder_id: req.placeholder_id }),
      applied_at: now,
    });

    return { kind: 'ok' };
  }

  // ── cart.void ───────────────────────────────────────────────────────

  /**
   * The gate shared by the void and handoff handlers: a signed-in session, a
   * cart store (or the in-memory guard's answer), an existing cart, and the
   * role / tenant-isolation / ownership check — in that order.
   */
  private resolveOwnedCart(
    cartId: string,
  ):
    | { kind: 'ok'; session: OperatorSessionRecord; store: CartStore; cart: StoredCart }
    | { kind: 'refused'; reason: CartRefusalReason } {
    const session = this.deps.getCurrentSession();
    if (session === null) return refuse('no_session');

    const store = this.deps.cartStore;
    if (store === undefined) return this.gateMutatingInMem(cartId) ?? refuse('not_implemented');

    const cart = store.getCart(cartId);
    if (cart === undefined) return refuse('wrong_owner');

    const denied = ownershipRefusal(session, cart);
    if (denied !== null) return refuse(denied);
    return { kind: 'ok', session, store, cart };
  }

  /**
   * T067 — Pre-handoff void (any role, no audit).
   * Post-handoff cancel is `cancelPostHandoff` below.
   */
  // eslint-disable-next-line @typescript-eslint/require-await
  async void(req: CartVoidRequest): Promise<CartVoidResponse> {
    const owned = this.resolveOwnedCart(req.cart_id);
    if (owned.kind !== 'ok') return owned;
    const { session, store, cart } = owned;

    // Idempotency check before terminal state — replaying after cancel succeeds.
    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) {
      if (replay.action_kind !== 'cart.void') return refuse('idempotency_payload_mismatch');
      return { kind: 'ok' };
    }

    // Terminal states (after idempotency so replays work on closed carts).
    const closed = voidRefusal(cart);
    if (closed !== null) return refuse(closed);

    const now = this.clock().toISOString();
    store.cancelCartAndOutbox(
      {
        cart_id: req.cart_id,
        cancelled_at: now,
        cancellation_reason: 'cashier_voided',
        last_action_id: req.idempotency_key,
        updated_at: now,
      },
      {
        action_id: req.idempotency_key,
        cart_id: req.cart_id,
        line_id: null,
        action_kind: 'cart.void',
        acting_operator_id: session.operator_id,
        // RT-184: a pre-handoff void needs no approver, and the renderer
        // never chooses one.
        attribution_operator_id: null,
        operator_session_id: session.id,
        payload_json: JSON.stringify(scrubPayloadForOutbox({ cart_id: req.cart_id })),
        applied_at: now,
      },
    );
    return { kind: 'ok' };
  }

  // ── cart.cancelPostHandoff ──────────────────────────────────────────

  /**
   * T067 — Post-handoff cancel (manager/admin or cashier+attribution).
   * Emits a `cart.cancel.post_handoff` audit event atomically with the
   * cancellation (FR-031/FR-033). The cart must be in `frozen_handed_off`.
   */
  // eslint-disable-next-line @typescript-eslint/require-await
  async cancelPostHandoff(
    req: CancelPostHandoffRequest,
  ): Promise<{ kind: 'ok' } | { kind: 'refused'; reason: CartRefusalReason }> {
    const gate = this.postHandoffCancelGate(req);
    if (gate.kind === 'refused') return gate;
    const { session, store, cart, isManager, paymentStatus } = gate;

    const replay = this.postHandoffCancelReplay(store, req);
    if (replay !== null) return replay;

    const precondition = postHandoffCancelRefusal(cart, req);
    if (precondition !== null) return refuse(precondition);

    const now = this.clock().toISOString();
    const event_id = randomUUID();

    let cancelled: boolean;
    try {
      cancelled = store.cancelFrozenCartAndOutbox(
        {
          cart_id: req.cart_id,
          cancelled_at: now,
          cancellation_reason: 'manager_voided_post_handoff',
          last_action_id: req.idempotency_key,
          updated_at: now,
        },
        {
          action_id: req.idempotency_key,
          cart_id: req.cart_id,
          line_id: null,
          action_kind: 'cart.cancel.post_handoff',
          acting_operator_id: session.operator_id,
          attribution_operator_id: null,
          operator_session_id: session.id,
          payload_json: JSON.stringify(
            scrubPayloadForOutbox({
              cart_id: req.cart_id,
              handoff_action_id: req.handoff_action_id,
            }),
          ),
          applied_at: now,
        },
        // Inside the transaction: a started, settled or force-failed payment
        // closes the sale to cancellation.
        () => paymentStatus(req.cart_id) === 'none',
        () => {
          this.consumeApprovalAndAuditCancel({ cart, session, req, isManager, event_id, now });
        },
      );
    } catch (err) {
      // RT-443: the approval did not hold; the transaction rolled back.
      if (err instanceof ApprovalRefused) return refuse(err.reason);
      throw err;
    }
    return cancelled ? { kind: 'ok' } : refuse('closed');
  }

  /**
   * The post-handoff cancel gate checks, in their original order: a session,
   * a cart store, the cart and its owner, manager attribution, and the
   * payments record. Returns what the cancel needs, or the refusal.
   */
  private postHandoffCancelGate(req: CancelPostHandoffRequest):
    | { kind: 'refused'; reason: CartRefusalReason }
    | {
        kind: 'ok';
        session: OperatorSessionRecord;
        store: CartStore;
        cart: StoredCart;
        isManager: boolean;
        paymentStatus: (cart_id: string) => CartPaymentStatus;
      } {
    const session = this.deps.getCurrentSession();
    if (session === null) return refuse('no_session');

    if (this.deps.cartStore === undefined) return refuse('not_implemented');

    const store = this.deps.cartStore;
    const cart = store.getCart(req.cart_id);
    if (cart === undefined) return refuse('wrong_owner');

    const denied = ownershipRefusal(session, cart);
    if (denied !== null) return refuse(denied);

    // A manager / admin cancels directly (RT-114 C6); a cashier needs a
    // main-verified manager approval (RT-443), consumed in the transaction.
    const isManager = session.role === 'manager' || session.role === 'admin';
    if (!isManager && (this.deps.approvals === undefined || req.approval_id === undefined)) {
      return refuse('manager_attribution_required');
    }
    // Without the payments record main cannot tell a paid sale from an unpaid
    // handoff, so refuse rather than guess.
    const paymentStatus = this.deps.cartPaymentStatus;
    if (paymentStatus === undefined) return refuse('not_implemented');

    return { kind: 'ok', session, store, cart, isManager, paymentStatus };
  }

  /**
   * Idempotency replay before the terminal-state guard, bound to the SAME
   * cart and handoff: a key reused for another cart must never report a
   * cancel that did not happen. Returns null when the key is new.
   */
  private postHandoffCancelReplay(
    store: CartStore,
    req: CancelPostHandoffRequest,
  ): { kind: 'ok' } | { kind: 'refused'; reason: CartRefusalReason } | null {
    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay === undefined) return null;
    return isSameCancelReplay(replay, req)
      ? { kind: 'ok' }
      : refuse('idempotency_payload_mismatch');
  }

  /**
   * Inside the post-handoff cancel transaction: consume the cashier's manager
   * approval (RT-443) and emit the `cart.cancel.post_handoff` audit event.
   * A refused approval throws `ApprovalRefused`, rolling the cancel back.
   */
  private consumeApprovalAndAuditCancel(ctx: {
    cart: StoredCart;
    session: OperatorSessionRecord;
    req: CancelPostHandoffRequest;
    isManager: boolean;
    event_id: string;
    now: string;
  }): void {
    const { cart, session, req, isManager, event_id, now } = ctx;
    const approvals = this.deps.approvals;
    const approvalId = req.approval_id;
    // The approver is recorded by users.id, the identity a consumed approval
    // carries; a manager session without one keeps its operator id.
    let approvingSupervisorId: string | null = isManager
      ? (session.manager_user_id?.toLowerCase() ?? session.operator_id)
      : null;
    if (!isManager && approvals !== undefined && approvalId !== undefined) {
      // RT-443: consume against the cart as it stood before this cancel
      // (`cart`, read by the caller; the conditional UPDATE proved it was still
      // frozen). A refusal throws and rolls the whole cancel back.
      const consumed = approvals.consume({
        approvalId,
        actionKind: 'cart.cancel_post_handoff',
        subjectRef: req.cart_id,
        subject: postHandoffApprovalSubject(cart, session) ?? {
          version: '',
          amountMinor: null,
        },
        session,
      });
      if (consumed.kind === 'refused') throw new ApprovalRefused(consumed.reason);
      approvingSupervisorId = consumed.approverUserId;
    }
    this.deps.auditEmitter?.emit({
      event_id,
      tenant_id: cart.tenant_id,
      branch_id: cart.branch_id,
      originating_terminal_id: cart.terminal_id,
      acting_operator_id: cart.owning_operator_id,
      session_id: session.id,
      shift_id: null,
      action_category: 'cart.cancel.post_handoff',
      created_at: now,
      approving_supervisor_id: approvingSupervisorId,
      payload: {
        cart_id: req.cart_id,
        handoff_action_id: req.handoff_action_id,
        ...(isManager || approvalId === undefined ? {} : { approval_id: approvalId }),
      },
    });
  }

  // ── cart.returnToSale (RT-26) ───────────────────────────────────────

  /**
   * Checkout Back/Esc: return the SAME `frozen_handed_off` cart to `editing`.
   *
   * 1. Session gate, then the ownership/tenant gate every cart handler applies
   *    (without `requireMutable` — the cart is frozen by definition).
   * 2. Fails closed without the payments guard: main must be able to prove no
   *    money moved before it unfreezes anything.
   * 3. Idempotency replay before the state guard, bound to the SAME cart and
   *    handoff (a lost response is retried with the same key and replays).
   * 4. The cart must still be frozen, on the handoff of its persisted
   *    envelope (`closed` / `stale_version` otherwise — a stale or replayed
   *    Back with a new key, or an old envelope).
   * 5. ONE transaction: the payments guard (refuses on any tender / settled /
   *    force-failed; cancels a zero-funds started attempt), the conditional
   *    `frozen_handed_off → editing` UPDATE that clears the persisted envelope,
   *    the outbox row and the `cart.return_to_sale` audit event.
   *
   * Lines, notes, versions, placeholders and the cart id are untouched: no new
   * cart, no void, no cancel. A blocked return refuses `frozen` (the cart stays
   * in Checkout) and writes nothing.
   */
  // eslint-disable-next-line @typescript-eslint/require-await
  async returnToSale(req: CartReturnToSaleRequest): Promise<CartReturnToSaleResponse> {
    const ctx = this.resolveReturnToSale(req);
    if (ctx.kind === 'replayed') return { kind: 'ok' };
    if (ctx.kind === 'refused') return ctx;
    if (!this.commitReturnToSale(ctx, req)) return refuse('frozen');

    this.deps.logger?.info(
      { event: 'cart.return_to_sale.ok', cart_id: req.cart_id },
      'cart.returnToSale',
    );
    return { kind: 'ok' };
  }

  /**
   * RT-26 — read-only eligibility for Checkout Back: the same gates and the
   * same payments proof as `returnToSale`, with NO writes (no outbox, no audit,
   * no attempt cancel). `returnable: false` for a cart that is not frozen on
   * this handoff, or whose payments record blocks a Back. Checkout keeps Back
   * disabled until this answers `true`, so a remount cannot re-enable Back
   * after tender was ever touched.
   */
  returnToSaleEligibility(
    req: CartReturnToSaleEligibilityRequest,
  ): Promise<CartReturnToSaleEligibilityResponse> {
    const gated = this.gateOwnedCart(req.cart_id);
    if (gated.kind !== 'ok') return Promise.resolve(gated);
    const allowed = this.deps.checkoutReturnAllowed;
    if (allowed === undefined) return Promise.resolve(refuse('not_implemented'));
    const returnable = returnToSaleRefusal(gated.cart, req) === null && allowed(req);
    return Promise.resolve({ kind: 'ok', returnable });
  }

  /**
   * RT-1339 (RT-286 S7) — read-only: the automatic offers the cart's live lines earn now.
   * Recomputed on every ask; nothing is written, nothing is stored on a line.
   */
  promotionPreview(req: CartPromotionPreviewRequest): Promise<CartPromotionPreviewResponse> {
    const gated = this.gateOwnedCart(req.cart_id);
    if (gated.kind !== 'ok') return Promise.resolve(gated);
    return Promise.resolve({
      kind: 'ok',
      preview: previewCartPromotions(gated.store, req.cart_id, this.deps.planPromotions),
    });
  }

  /**
   * Steps 1–4 of `returnToSale`: gates, fail-closed wiring, replay, state.
   * `replayed` = this exact Back was already applied (the caller answers `ok`).
   */
  private resolveReturnToSale(
    req: CartReturnToSaleRequest,
  ):
    | { kind: 'refused'; reason: CartRefusalReason }
    | { kind: 'replayed' }
    | ({ kind: 'ready' } & ReturnToSaleContext) {
    const gated = this.gateOwnedCart(req.cart_id);
    if (gated.kind !== 'ok') return gated;
    const { session, store, cart } = gated;

    const release = this.deps.releaseCheckoutPayment;
    if (release === undefined) return refuse('not_implemented');

    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) {
      return isSameReturnReplay(replay, req)
        ? { kind: 'replayed' }
        : refuse('idempotency_payload_mismatch');
    }

    const precondition = returnToSaleRefusal(cart, req);
    if (precondition !== null) return refuse(precondition);
    return { kind: 'ready', session, store, cart, release };
  }

  /**
   * Step 5: ONE transaction — payments guard, conditional cart UPDATE, outbox
   * row, audit event. `false` when the payments guard refused (nothing written).
   */
  private commitReturnToSale(ctx: ReturnToSaleContext, req: CartReturnToSaleRequest): boolean {
    const { session, store, cart, release } = ctx;
    const now = this.clock().toISOString();
    const event_id = randomUUID();
    let cancelledAttemptId: string | null = null;

    return store.returnFrozenCartToSaleAndOutbox(
      { cart_id: req.cart_id, last_action_id: req.idempotency_key, updated_at: now },
      returnToSaleOutboxRow(req, session, now),
      () => {
        const outcome = release({
          cart_id: req.cart_id,
          handoff_action_id: req.handoff_action_id,
          action_id: req.idempotency_key,
          at: now,
          session_id: session.id,
        });
        if (outcome.kind !== 'released') return false;
        cancelledAttemptId = outcome.cancelled_attempt_id;
        return true;
      },
      () => {
        this.deps.auditEmitter?.emit({
          event_id,
          tenant_id: cart.tenant_id,
          branch_id: cart.branch_id,
          originating_terminal_id: cart.terminal_id,
          acting_operator_id: session.operator_id,
          session_id: session.id,
          shift_id: null,
          action_category: 'cart.return_to_sale',
          created_at: now,
          approving_supervisor_id: null,
          payload: {
            cart_id: req.cart_id,
            handoff_action_id: req.handoff_action_id,
            cancelled_payment_attempt_id: cancelledAttemptId,
          },
        });
      },
    );
  }

  /**
   * Session gate → DB store → cart lookup → ownership/tenant gate, WITHOUT
   * `requireMutable` (a handed-off cart is frozen by definition).
   */
  private gateOwnedCart(
    cart_id: string,
  ):
    | { kind: 'refused'; reason: CartRefusalReason }
    | { kind: 'ok'; session: OperatorSessionRecord; store: CartStore; cart: StoredCart } {
    const session = this.deps.getCurrentSession();
    if (session === null) return refuse('no_session');

    const store = this.deps.cartStore;
    if (store === undefined) return refuse('not_implemented');

    const cart = store.getCart(cart_id);
    if (cart === undefined) return refuse('wrong_owner');

    const denied = ownershipRefusal(session, cart);
    if (denied !== null) return refuse(denied);
    return { kind: 'ok', session, store, cart };
  }

  // ── cart.handoff ────────────────────────────────────────────────────

  /**
   * T086 — 7-step handoff construction algorithm.
   *
   * Step 1: requireOperatorSession (no_session gate)
   * Step 2: ownership + tenant + role check (no mutable guard yet)
   * Step 3: idempotency replay (allowed even for frozen carts)
   * Step 4: mutable-state guard (requireMutable: true)
   * Step 5: T088 handing_off freeze guard
   * Step 6: per_line_versions staleness check
   * Step 7: build PaymentIntentEnvelope via builder
   * Step 8: atomic transaction (outbox + freeze + persist + audit)
   * Step 9: return frozen envelope
   *
   * SECURITY: Envelope contains no session credentials, PINs, or secrets.
   * Do NOT claim payment succeeded — this only freezes the cart.
   */
  // eslint-disable-next-line @typescript-eslint/require-await
  async handoff(req: CartHandoffRequest): Promise<CartHandoffResponse> {
    // Steps 1-2 — session gate, then ownership, role and tenant isolation (without
    // requireMutable — idempotency replay must be allowed even for already-frozen
    // carts, so the mutable guard is deferred).
    const owned = this.resolveOwnedCart(req.cart_id);
    if (owned.kind !== 'ok') return owned;
    const { session, store, cart } = owned;

    // Step 3 — idempotency replay (before mutable guard so frozen carts can replay).
    const replay = store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) return handoffReplayResponse(store, req.cart_id, replay);

    // Step 4 — mutable-state guard (after idempotency, so replay always works).
    const mutabilityGate = requireOperatorSession({
      session,
      allowedRoles: ['cashier', 'manager', 'admin'],
      cart: {
        operator_session_id: cart.operator_session_id,
        tenant_id: cart.tenant_id,
        branch_id: cart.branch_id,
        state: cart.state as CartState,
      },
      requireMutable: true,
    });
    if (mutabilityGate.kind !== 'ok') return refuse(mutabilityGate.reason);

    // T088 freeze guard: defence-in-depth — requireMutable doesn't block
    // handing_off. RT-440: nor a parked cart.
    const locked = lockedCartRefusal(cart);
    if (locked !== null) return refuse(locked);

    // Step 5 — per_line_versions staleness check.
    if (hasStaleLineVersion(store, req.cart_id, req.per_line_versions)) {
      return refuse('stale_version');
    }

    // Step 5a — RT-614 (envelope step 3a): every discount placeholder the
    // envelope would carry must be manager-authorised (`discount-trust.ts`).
    if (hasUntrustedDiscountPlaceholder(store, cart)) return refuse('unauthorized_discount');

    // Step 5b — RTV-20 (spec 043 §8.2): under the price list, an item with no
    // price in effect any more cannot be tendered; its line must be removed.
    const lines = store.getActiveLines(req.cart_id);
    const seen = new Set(req.per_line_versions.map((l) => l.line_id));
    const unpriced = this.deps.pricing?.tenderRefusal(cart.tenant_id, lines, seen) ?? null;
    if (unpriced !== null) return refuse(unpriced);

    const now = this.clock().toISOString();
    const handoff_action_id = req.idempotency_key;

    // Step 6 — build the PaymentIntentEnvelope.
    const built = buildPaymentIntentEnvelope({
      cart_id: req.cart_id,
      handoff_action_id,
      session,
      terminal_id: cart.terminal_id,
      tenant_id: cart.tenant_id,
      branch_id: cart.branch_id,
      created_at: now,
      store,
      ...(this.deps.planPromotions === undefined
        ? {}
        : { planPromotions: this.deps.planPromotions }),
      ...(this.deps.pricing === undefined
        ? {}
        : { linePricing: (lineId: string) => this.deps.pricing?.pricingOf(lineId) ?? null }),
    });

    if (built.kind !== 'ok') return refuse(ENVELOPE_BUILD_REFUSAL[built.kind]);

    const { envelope } = built;
    const envelopeJson = JSON.stringify(envelope);
    const event_id = randomUUID();

    // Step 7 — atomic transaction: outbox + cart freeze + audit.
    store.handoffCartAndOutbox(
      {
        cart_id: req.cart_id,
        frozen_at: now,
        handoff_envelope_json: envelopeJson,
        last_action_id: handoff_action_id,
        updated_at: now,
      },
      {
        action_id: handoff_action_id,
        cart_id: req.cart_id,
        line_id: null,
        action_kind: 'cart.handoff_to_payment',
        acting_operator_id: session.operator_id,
        attribution_operator_id: null,
        operator_session_id: session.id,
        payload_json: JSON.stringify(
          scrubPayloadForOutbox({
            cart_id: req.cart_id,
            handoff_action_id,
            line_count: built.line_count,
            subtotal_minor: envelope.subtotal_minor,
          }),
        ),
        applied_at: now,
      },
      () => {
        this.deps.auditEmitter?.emit({
          event_id,
          tenant_id: cart.tenant_id,
          branch_id: cart.branch_id,
          originating_terminal_id: cart.terminal_id,
          acting_operator_id: session.operator_id,
          session_id: session.id,
          shift_id: null,
          action_category: 'cart.handoff_to_payment',
          created_at: now,
          approving_supervisor_id: null,
          payload: {
            cart_id: req.cart_id,
            handoff_action_id,
            line_count: built.line_count,
            subtotal_minor: envelope.subtotal_minor,
          },
        });
      },
    );

    // Step 8 — return the frozen envelope, without manager attribution.
    return { kind: 'ok', envelope: rendererEnvelope(envelope) };
  }

  // ── cart.subscribe ──────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  subscribe(_req: CartSubscribeRequest): Promise<CartSubscribeResponse> {
    const gate = requireOperatorSession({
      session: this.deps.getCurrentSession(),
      allowedRoles: ['cashier', 'manager', 'admin'],
    });
    if (gate.kind !== 'ok') return Promise.resolve(refuse(gate.reason));
    return Promise.resolve(refuse('not_implemented'));
  }

  // ── cart.snapshot ───────────────────────────────────────────────────

  /**
   * V5 active cart read. READ-ONLY: no outbox row, no audit event, no write.
   *
   * 1. `requireOperatorSession` first (AD-1) — no session / role → refuse.
   * 2. The cart is looked up by the renderer-held `cart_id` only; scope is
   *    NEVER taken from the request.
   * 3. The same ownership/tenant gate every cart handler applies (cashier:
   *    own session only; manager/admin: same tenant+branch), WITHOUT
   *    `requireMutable`, so frozen and cancelled carts stay readable.
   * 4. Returns the display-safe projection: active lines as persisted,
   *    opaque discount placeholder refs, and the persisted envelope only for
   *    a handed-off cart.
   */
  /** RT-1178 — a line's product flags for `snapshot`; none when unknown. */
  private lineFlags(tenant_id: string, item_ref: string): ProductAwarenessFlags {
    const flags = this.deps.productFlags?.(tenant_id, item_ref) ?? null;
    return {
      controlled_substance: flags?.controlled_substance ?? false,
      prescription_required: flags?.prescription_required ?? false,
    };
  }

  snapshot(req: CartSnapshotRequest): Promise<CartSnapshotResponse> {
    const gate = requireOperatorSession({
      session: this.deps.getCurrentSession(),
      allowedRoles: ['cashier', 'manager', 'admin'],
    });
    if (gate.kind !== 'ok') return Promise.resolve(refuse(gate.reason));

    const store = this.deps.cartStore;
    if (store === undefined) return Promise.resolve(refuse('not_implemented'));

    const cart = store.getCart(req.cart_id);
    if (cart === undefined) return Promise.resolve(refuse('wrong_owner'));

    const ownership = requireOperatorSession({
      session: gate.session,
      allowedRoles: ['cashier', 'manager', 'admin'],
      cart: {
        operator_session_id: cart.operator_session_id,
        tenant_id: cart.tenant_id,
        branch_id: cart.branch_id,
        state: cart.state as CartState,
      },
    });
    if (ownership.kind !== 'ok') return Promise.resolve(refuse(ownership.reason));

    const state = cart.state as CartState;
    const payable =
      state === CartState.frozen_handed_off
        ? this.frozenCartPayment(cart.cart_id, cart.handoff_envelope_json)
        : { paid: false, envelope: null };
    if (payable === null) return Promise.resolve(refuse('not_implemented'));
    const { paid, envelope } = payable;
    // A handed-off or cancelled cart is past the check: only an open one can still lose a price.
    const open = state === CartState.empty || state === CartState.editing;
    const unsellable = open ? this.unsellableLines(store, cart) : [];

    this.deps.logger?.info({ event: 'cart.snapshot.ok', cart_id: cart.cart_id }, 'cart.snapshot');
    return Promise.resolve({
      kind: 'ok',
      snapshot: {
        cart_id: cart.cart_id,
        state,
        lines: store.getActiveLines(cart.cart_id).map((line) => ({
          line_id: line.line_id,
          display_name: line.display_name,
          quantity: line.quantity,
          unit_price_minor: line.unit_price_minor,
          line_subtotal_minor: line.line_subtotal_minor,
          note: line.note,
          version: line.version,
          ...this.lineFlags(cart.tenant_id, line.item_ref),
          ...(unsellable.includes(line.line_id) ? { unsellable: true as const } : {}),
        })),
        discount_placeholders: store
          .getDiscountPlaceholdersForCart(cart.cart_id)
          .map((dp) => ({ placeholder_id: dp.placeholder_id, line_id: dp.line_id })),
        paid,
        envelope,
      },
    });
  }

  /**
   * Payment view of a handed-off cart for `snapshot`. A settled cart is a
   * completed sale: `paid` and no payable envelope, so it can never be offered
   * to payment again. `null` (refuse generically) when the payments record is
   * not wired or the persisted envelope is unreadable — never parse text.
   */
  private frozenCartPayment(
    cart_id: string,
    envelopeJson: string | null,
  ): { paid: boolean; envelope: Readonly<PaymentIntentEnvelope> | null } | null {
    const paymentStatus = this.deps.cartPaymentStatus;
    if (paymentStatus === undefined) return null;
    if (paymentStatus(cart_id) === 'settled') return { paid: true, envelope: null };
    const persisted = parseEnvelope(envelopeJson);
    return persisted === null ? null : { paid: false, envelope: rendererEnvelope(persisted) };
  }

  // ── Internal gates ──────────────────────────────────────────────────

  /** S1-compat: in-memory cart map gate (used when no DB cartStore). */
  private gateMutatingInMem(
    cart_id: string,
  ): { kind: 'refused'; reason: CartRefusalReason } | null {
    const session = this.deps.getCurrentSession();
    if (session === null) return refuse('no_session');
    const cart = this.inMemCarts.get(cart_id);
    if (cart === undefined) return refuse('wrong_owner');
    const gate = requireOperatorSession({
      session,
      allowedRoles: ['cashier', 'manager', 'admin'],
      cart: {
        operator_session_id: cart.operator_session_id,
        tenant_id: cart.tenant_id,
        branch_id: cart.branch_id,
        state: cart.state,
      },
      requireMutable: true,
    });
    if (gate.kind !== 'ok') return refuse(gate.reason);
    return null;
  }

  /**
   * What the resolver await in `linesAdd` may have changed, or null to proceed:
   * - RT-350: the IPC lock guard only checks at entry, so if the session that
   *   started this add signed out, was swapped or locked, write nothing under it;
   * - RT-349: a same-key add that committed meanwhile is replayed rather than
   *   hitting the outbox primary key.
   */
  private recheckAfterResolve(
    req: CartLinesAddRequest,
    gated: MutableCartContext,
  ): CartLinesAddResponse | null {
    if (!this.isSessionStillLive(gated.session)) return refuse('no_session');
    const replay = gated.store.getOutboxRow(req.idempotency_key);
    if (replay !== undefined) return this.replayLinesAdd(req, gated.store, replay);
    return null;
  }

  /** RT-350 — `origin` is still the current, unlocked session. */
  private isSessionStillLive(origin: OperatorSessionRecord): boolean {
    const current = this.deps.getCurrentSession();
    return current !== null && current.id === origin.id && current.lock_state !== 'locked';
  }

  /**
   * Shared trust-boundary preamble for the mutating line/discount handlers
   * (AD-1): live session → S1 in-mem fallback gate → cart lookup →
   * role/ownership/mutability gate → handing_off freeze.
   */
  private resolveMutableCart(
    cart_id: string,
  ): { kind: 'refused'; reason: CartRefusalReason } | ({ kind: 'ok' } & MutableCartContext) {
    const session = this.deps.getCurrentSession();
    if (session === null) return refuse('no_session');

    if (this.deps.cartStore === undefined) {
      // S1-compat path: gate then refuse not_implemented.
      const guard = this.gateMutatingInMem(cart_id);
      return guard ?? refuse('not_implemented');
    }

    const store = this.deps.cartStore;
    const cart = store.getCart(cart_id);
    if (cart === undefined) return refuse('wrong_owner');

    const gate = requireOperatorSession({
      session,
      allowedRoles: ['cashier', 'manager', 'admin'],
      cart: {
        operator_session_id: cart.operator_session_id,
        tenant_id: cart.tenant_id,
        branch_id: cart.branch_id,
        state: cart.state as CartState,
      },
      requireMutable: true,
    });
    if (gate.kind !== 'ok') return refuse(gate.reason);
    const locked = lockedCartRefusal(cart);
    if (locked !== null) return refuse(locked);

    return { kind: 'ok', session, store, cart };
  }
}
