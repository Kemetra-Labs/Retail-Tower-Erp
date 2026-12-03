/**
 * RT-454 S3 — the `trackedLines.*` bridge types (`pos-sales/tracked-lines.yaml`).
 *
 * `off` means tracked selling is not on for this till (the safety feed says off, or it has not synced
 * under this pairing): the renderer offers no lot and does not ask. `unavailable` means the server could
 * not be asked or did not answer with a contract-valid 200: a tracked line cannot be completed and must be
 * removed (contract: online-required selling). A refusal is a business answer with one reason and no
 * override.
 */

type TrackedLineRefusalReason =
  | 'unknown_identity'
  | 'wrong_product'
  | 'expired'
  | 'held'
  | 'recalled'
  | 'profile_mismatch'
  | 'not_sellable';

type TrackingSelection = 'scanned' | 'fefo_suggested' | 'operator_selected';

type TrackedLinesRefusal = 'no_session' | 'invalid_request';

export interface TrackedLotView {
  readonly identity_id: string;
  readonly code: string;
  /** ISO calendar date; null for a lot without one. */
  readonly expiry_date: string | null;
}

interface TrackedLotRowView extends TrackedLotView {
  /** 1-based server FEFO rank (1 = the suggestion); null when the FEFO policy is off. */
  readonly fefo_rank: number | null;
  /** Advisory sellable on-hand as an exact decimal string; null until positions are live. */
  readonly sellable_position: string | null;
}

export type TrackedLinesStatusResponse =
  | {
      readonly kind: 'ok';
      readonly tracked_selling_enabled: boolean;
      readonly stale: boolean;
      readonly safety_revision: number | null;
      readonly synced_at: string | null;
    }
  | { readonly kind: 'refused'; readonly reason: TrackedLinesRefusal };

interface TrackedLotsRequest {
  readonly product_id: string;
}

export type TrackedLotsResponse =
  | {
      readonly kind: 'ok';
      readonly product_id: string;
      readonly business_date: string;
      readonly fefo_policy: 'off' | 'suggest';
      readonly safety_revision: number;
      readonly lots: readonly TrackedLotRowView[];
    }
  | { readonly kind: 'off' | 'unavailable' }
  | { readonly kind: 'refused'; readonly reason: TrackedLinesRefusal };

interface TrackedLineValidateRequest {
  readonly product_id: string;
  /** Exactly one of `identity_id` and `code`; `expiry_date` (as scanned) only with `code`. */
  readonly identity_id?: string;
  readonly code?: string;
  readonly expiry_date?: string;
  /** Strictly positive decimal string. */
  readonly quantity: string;
  readonly selection: TrackingSelection;
  /** The till's own draft-line reference (1–100 characters, never PII). */
  readonly draft_line_ref: string;
}

interface ValidationCommonView {
  readonly validation_id: string;
  readonly validated_at: string;
  readonly safety_revision: number;
}

export type TrackedLineValidateResponse =
  | (ValidationCommonView & {
      readonly kind: 'accepted';
      readonly identity: TrackedLotView;
      readonly fefo_suggestion: TrackedLotView | null;
    })
  | (ValidationCommonView & {
      readonly kind: 'refused_lot';
      readonly reason: TrackedLineRefusalReason;
    })
  | { readonly kind: 'off' | 'unavailable' }
  | { readonly kind: 'refused'; readonly reason: TrackedLinesRefusal };

export interface TrackedLinesBridgeAPI {
  status(req: Record<string, never>): Promise<TrackedLinesStatusResponse>;
  lots(req: TrackedLotsRequest): Promise<TrackedLotsResponse>;
  validate(req: TrackedLineValidateRequest): Promise<TrackedLineValidateResponse>;
}
