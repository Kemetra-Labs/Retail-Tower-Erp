export type CartRefusalReason =
  | 'no_session'
  | 'role_denied'
  | 'wrong_owner'
  | 'tenant_isolation'
  | 'frozen'
  | 'closed'
  | 'stale_version'
  | 'empty_cart'
  | 'note_too_long'
  | 'note_forbidden_pattern'
  | 'manager_attribution_required'
  | 'idempotency_payload_mismatch'
  | 'not_implemented'
  /**
   * RT-113 P2 — the session lost its authority (taken over on another till,
   * account refused, device revoked) and ends at its next safe point: no NEW
   * sale may start. Generic: no cause is disclosed (10763 §3).
   */
  | 'authority_conflict'
  /**
   * RT-308 (RT-113 P3, 10763 D6) — the session was admitted offline from a
   * sealed grant and that grant has expired: no NEW sale may start. The
   * current sale may still complete or be held; nothing is reversed.
   */
  | 'offline_authority_expired'
  /**
   * RT-254 — `cart.undoLast`: the named action is no longer the cart's
   * eligible last action (a later mutation, handoff, or changed line state).
   * Generic: the renderer only dismisses its Undo affordance.
   */
  | 'undo_not_available'
  /**
   * RT-443 (MA-2) — `cart.cancelPostHandoff` by a cashier: the manager approval
   * named is unknown, used, expired, for another action or requester
   * (`approval_invalid`), or the cart changed since it was approved
   * (`approval_stale`). Nothing was cancelled; ask for a new approval.
   */
  | 'approval_invalid'
  | 'approval_stale'
  /**
   * RT-440 (spec 024 K5) — the cart is parked: it changes only through
   * `cart.resume`. Every other cart mutation refuses it.
   */
  | 'cart_parked'
  /**
   * RT-614 (RT-28, envelope step 3a) — `cart.handoff`: the cart holds a
   * manual-discount placeholder no manager authorised (no
   * `cart.discount.manager_authorized` audit row names it). Remove it, or
   * re-add it with manager authority, then hand off again.
   */
  | 'unauthorized_discount'
  /**
   * RT-854 (RT-699 I1, doc 28 §7) — `cart.discountPlaceholders.add`: the token
   * is not a canonical `manual_pct_<P>` / `manual_amt_<M>`, the amount is
   * above the line gross or unsafe, or the reason is missing on the direct
   * path or outside the closed list. Nothing was written.
   */
  | 'invalid_payload'
  /** RT-854 (OD-28-6) — the line already holds a manual discount; remove it first (D4). */
  | 'discount_already_applied'
  /**
   * RT-854 (OD-28-7) — the line's quantity cannot change while it holds a
   * manual discount (a change, a re-scan merge). Remove the discount first.
   */
  | 'line_discounted'
  /**
   * RT-1052 — `cart.lines.add`: the sale already holds `MAX_SALE_LINES`
   * distinct lines. A new item is refused; a re-scan of an item already in
   * the sale still merges. Nothing was written.
   */
  | 'line_limit'
  /**
   * RTV-20 (spec 043) — only under the price list. `no_price`: the item has no price in effect.
   * `pricing_out_of_date`: the Store's offline setting does not allow a sale from a list this old, or
   * the till has no usable list. `price_changed`: the price in effect is no longer this line's price, so
   * another unit must be scanned. `line_unsellable`: at handoff, a line's item has no price in effect any
   * more and must be removed first. Nothing was written.
   */
  | 'no_price'
  | 'pricing_out_of_date'
  | 'price_changed'
  | 'line_unsellable';

export interface CartRefusal {
  readonly kind: 'refused';
  readonly reason: CartRefusalReason;
}
