/**
 * RT-1836 — the `lostDemand.*` bridge: the cashier records that a customer asked for an item the store
 * could not sell (Backend-Core `posCaptureLostDemand`, `catalog/lost-demand.yaml`). One write-only member;
 * the record is queued locally and sent in the background, so the answer never waits on the network.
 *
 * The renderer names only the subject, the reason and the quantity. Tenant, store, terminal, the event key,
 * the business day and the instant are main's (from the pairing and the clock), never the renderer's.
 */

export const LOST_DEMAND_IPC_CHANNELS = {
  /** Queue one lost-demand event. */
  RECORD: 'lostDemand:record',
} as const;

export const LOST_DEMAND_REASONS = ['out_of_stock', 'not_carried'] as const;
export type LostDemandReason = (typeof LOST_DEMAND_REASONS)[number];

export const LOST_DEMAND_ITEM_KINDS = ['product', 'barcode', 'text'] as const;

/** The contract's `quantity_requested` bounds. */
export const LOST_DEMAND_QUANTITY_MIN = 1;
export const LOST_DEMAND_QUANTITY_MAX = 99;
/** The contract's `barcode` bound. */
export const LOST_DEMAND_BARCODE_MAX = 200;

/** Exactly one subject, the one `item_kind` names. */
export type LostDemandSubject =
  | { readonly item_kind: 'product'; readonly product_id: string }
  | { readonly item_kind: 'barcode'; readonly barcode: string }
  | { readonly item_kind: 'text'; readonly description: string };

export type LostDemandRecordRequest = LostDemandSubject & {
  readonly reason: LostDemandReason;
  readonly quantity: number;
};

/**
 * `recorded`: queued (it is sent later, also after a restart). A refusal is generic except
 * `pii_suspected` and `too_short`, which the cashier can fix by rewording; it never echoes the value.
 */
export type LostDemandRecordResponse =
  | { readonly kind: 'recorded' }
  | {
      readonly kind: 'refused';
      readonly reason: 'no_session' | 'invalid_request' | 'pii_suspected' | 'too_short' | 'failed';
    };

export interface LostDemandBridgeAPI {
  record(request: LostDemandRecordRequest): Promise<LostDemandRecordResponse>;
}
