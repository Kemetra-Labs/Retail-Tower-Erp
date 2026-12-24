/**
 * When a manual write-off needs a second person: Jira RTV-28 (pure, no I/O).
 *
 *   - The tenant's setting is a `limit` of 0 or more, or `none`. No row, an empty mode and a value this code cannot read
 *     are all `limit 0`: every write-off needs approval. Only an explicit `none` turns the check off.
 *   - `limit 0` is decided before any value is looked at, so no price or rounding can let a write-off pass.
 *   - Above 0, a value that is not known always needs approval, and what the same person already wrote off without
 *     approval in the same store in the last 24 hours counts too.
 *   - Under `none` a store manager's write-off from a hold status still waits, because RTV-29 leaves held stock to an
 *     owner or tenant admin.
 */
import type { InventoryStatus } from '@data-pulse-2/db';

import { isSensitiveMove } from '../position-events/position-event.rules';

export type WriteOffLimit = { readonly mode: 'none' } | { readonly mode: 'limit'; readonly amount: bigint };

/** The starting limit of a tenant that never chose one (owner decision 2026-12-23). */
const DEFAULT_WRITE_OFF_LIMIT: WriteOffLimit = Object.freeze({ mode: 'limit', amount: 0n });

/** Values are quantity (4 decimals) x price (4 decimals), so they and the limit are compared at 8. */
const VALUE_DECIMALS = 8;

/** Digits of a non-negative decimal as an integer at `scale` decimals; null when it is not one, or is finer than that. */
function scaled(text: string, scale: number): bigint | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const fraction = (match[2] ?? '').replace(/0+$/, '');
  if (fraction.length > scale) return null;
  return BigInt(match[1]! + fraction.padEnd(scale, '0'));
}

/** The setting in effect for a stored row. */
export function writeOffLimitOf(
  row: { readonly mode: string | null; readonly amount: string | null } | undefined,
): WriteOffLimit {
  if (row?.mode === 'none') return { mode: 'none' };
  const amount = row?.mode === 'limit' && row.amount !== null ? scaled(row.amount, VALUE_DECIMALS) : null;
  return amount === null ? DEFAULT_WRITE_OFF_LIMIT : { mode: 'limit', amount };
}

/** A value at 8 decimals as the exact decimal text a NUMERIC column and the API take. */
export function valueText(value: bigint, decimals: 4 | 8 = VALUE_DECIMALS): string {
  const digits = (value / 10n ** BigInt(VALUE_DECIMALS - decimals)).toString().padStart(decimals + 1, '0');
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

/** A non-negative stored value (NUMERIC text) back at 8 decimals. */
export function valueOf(text: string): bigint {
  const value = scaled(text, VALUE_DECIMALS);
  if (value === null) throw new Error('write-off value: not a non-negative decimal');
  return value;
}

export type UnknownValueCause = 'no_product' | 'no_price' | 'zero_price' | 'currency' | 'unit';
export type WriteOffValue =
  | { readonly known: true; readonly value: bigint }
  | { readonly known: false; readonly cause: UnknownValueCause };

/**
 * Prices are per piece and the stocking unit is free text, so only a unit that means one piece can be valued. Kept apart
 * from the till-sale list (`piece-units.ts` in packages/db, RTV-107): a name added here lets write-offs skip approval.
 */
const PIECE_UNITS: ReadonlySet<string> = new Set(['each', 'ea', 'piece', 'pcs', 'pc', 'unit', 'nos']);

/** The selling value of a write-off of `quantity` (either sign, as a decimal with up to 4 decimals). */
export function writeOffValue(input: {
  readonly tenantProductRef: string | null;
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly price: { readonly amount: string; readonly currencyCode: string } | null;
}): WriteOffValue {
  if (input.tenantProductRef === null) return { known: false, cause: 'no_product' };
  if (!PIECE_UNITS.has(input.stockingUnit.trim().toLowerCase())) return { known: false, cause: 'unit' };
  if (input.price === null) return { known: false, cause: 'no_price' };
  if (input.price.currencyCode !== 'EGP') return { known: false, cause: 'currency' };
  const price = scaled(input.price.amount, 4);
  const quantity = scaled(input.quantity.replace(/^-/, ''), 4);
  if (price === null || quantity === null) return { known: false, cause: 'no_price' };
  if (price === 0n) return { known: false, cause: 'zero_price' };
  return { known: true, value: price * quantity };
}

const HOLD_STATUSES: ReadonlySet<InventoryStatus> = new Set(['quality_hold', 'recall_hold']);

export type ApprovalCause = 'always' | 'unknown_value' | 'over_limit' | 'held_stock';

/** Why these lines need a second person, or null when they may be recorded at once. */
export function approvalNeeded(input: {
  readonly limit: WriteOffLimit;
  readonly lines: ReadonlyArray<{ readonly value: WriteOffValue; readonly status: InventoryStatus }>;
  /** What the same person wrote off without approval in this store in the last 24 hours. */
  readonly recentTotal: bigint;
  /** The recorder is an owner or tenant admin of this tenant, by membership. */
  readonly recorderIsSenior: boolean;
}): ApprovalCause | null {
  const { limit } = input;
  if (limit.mode === 'limit' && limit.amount === 0n) return 'always';
  if (!input.recorderIsSenior && input.lines.some((l) => HOLD_STATUSES.has(l.status))) return 'held_stock';
  if (limit.mode === 'none') return null;
  let total = input.recentTotal;
  for (const { value } of input.lines) {
    if (!value.known) return 'unknown_value';
    total += value.value;
  }
  return total > limit.amount ? 'over_limit' : null;
}

const APPROVER_ROLES: ReadonlySet<string> = new Set(['owner', 'tenant_admin', 'store_manager']);
const SENIOR_ROLES: ReadonlySet<string> = new Set(['owner', 'tenant_admin']);

/** True for an owner or tenant admin; `role` is the person's own active membership, never platform-admin authority. */
export function isSenior(role: string | null): boolean {
  return role !== null && SENIOR_ROLES.has(role);
}

export type ApproverRefusal = 'own_request' | 'not_an_approver' | 'needs_owner_or_admin';

/**
 * Why this person may not approve the request, or null. Roles are the active membership roles at this moment, with
 * access to the request's store; null when there is none (a platform admin who is not a member has none).
 */
export function approverRefusal(input: {
  readonly recorderId: string;
  readonly recorderRole: string | null;
  readonly approverId: string;
  readonly approverRole: string | null;
  readonly statuses: readonly InventoryStatus[];
}): ApproverRefusal | null {
  if (input.approverId.toLowerCase() === input.recorderId.toLowerCase()) return 'own_request';
  if (input.approverRole === null || !APPROVER_ROLES.has(input.approverRole)) return 'not_an_approver';
  const oneIsSenior = isSenior(input.recorderRole) || isSenior(input.approverRole);
  return input.statuses.some(isSensitiveMove) && !oneIsSenior ? 'needs_owner_or_admin' : null;
}
