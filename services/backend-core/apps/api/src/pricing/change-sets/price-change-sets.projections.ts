/**
 * RT-1484 (RT-282 PR-09b) — wire projections, the list keyset cursor and the service errors of
 * `pricing/price-change-sets.yaml` 1.0.0-draft (`PriceChangeSetHeader`, `PriceChangeSet`,
 * `PriceChangeSetPage`). Pure: the unit spec drives them with rows.
 *
 * No projection carries `tenant_id`, `domain` or `correlation_id` (not in the contract schemas,
 * which are `additionalProperties: false`).
 */
import { z } from "zod";

import { decodeOpaque, encodeOpaque, InvalidCursorError } from "../../common/cursor/opaque-cursor";
import { isRfc3339Instant } from "../pricing-query";
import type { PriceChangeItem } from "./price-change-sets.dto";

// ---------------------------------------------------------------------------
// Errors (mapped to HTTP by the controller)
// ---------------------------------------------------------------------------

/** A set of another tenant, or absent → the non-disclosing 404. */
export class PriceChangeSetNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "PriceChangeSetNotFoundError";
  }
}

export type PriceChangeSetConflictCode =
  | "version_conflict"
  | "change_set_invalid_state"
  | "change_set_not_validated"
  | "price_book_missing"
  | "pricing_authority_legacy"
  // RT-1484 PR-10b: submit, approve and publish.
  | "stale_validation"
  | "preview_changed";

/** A 409 of the contract's `Conflict` list; nothing was written. */
export class PriceChangeSetConflictError extends Error {
  /** `detail` replaces the code's standard message when a refusal needs its own (RT-1484 PR-6, t1). */
  constructor(
    readonly code: PriceChangeSetConflictCode,
    readonly detail?: string,
  ) {
    super(code);
    this.name = "PriceChangeSetConflictError";
  }
}

export type PriceChangeSetUnprocessableCode =
  | "change_set_empty"
  | "change_set_too_large"
  | "change_set_no_target_store"
  | "lead_time_violation"
  // RT-1484 PR-10b: the contract's `SubmitUnprocessable` (submit, approve).
  | "blocking_findings"
  | "acknowledgement_required"
  // RT-1484 PR-6 (review round 1, m3): a rollback the generator cannot express exactly.
  | "rollback_unsupported"
  | "rollback_from_past";

/** A 422 of the contract's `ValidateUnprocessable` or `SubmitUnprocessable` list; nothing was stored. */
export class PriceChangeSetUnprocessableError extends Error {
  constructor(
    readonly code: PriceChangeSetUnprocessableCode,
    message: string,
  ) {
    super(message);
    this.name = "PriceChangeSetUnprocessableError";
  }
}

/**
 * RT-1484 PR-10b: a 403 of the contract's `WriteForbidden` list, `self_approval_forbidden` (four
 * eyes: a sensitive set approved by its author or submitter, or published with such an approval).
 */
export class PriceChangeSetForbiddenError extends Error {
  constructor(readonly code: "self_approval_forbidden") {
    super(code);
    this.name = "PriceChangeSetForbiddenError";
  }
}

/**
 * RT-1484 PR-6: `409 rollback_blocked` (contract `RollbackBlocked`): revisions after the target's
 * published or ended rows on what the rollback would restore. Nothing was written.
 */
export class PriceChangeSetRollbackBlockedError extends Error {
  constructor(readonly blockingRevisionNos: readonly number[]) {
    super("rollback_blocked");
    this.name = "PriceChangeSetRollbackBlockedError";
  }
}

/** A list cursor this operation did not issue → 400 `validation_error`. */
export class ChangeSetListCursorError extends InvalidCursorError {
  constructor(message?: string) {
    super(message);
    this.name = "ChangeSetListCursorError";
  }
}

// ---------------------------------------------------------------------------
// Rows and bodies
// ---------------------------------------------------------------------------

export type ChangeSetState =
  | "draft"
  | "validated"
  | "pending_approval"
  | "approved"
  | "published"
  | "superseded"
  | "rolled_back"
  | "cancelled";
export type ChangeSetKind = "standard" | "emergency" | "rollback" | "legacy_import";

/** A `change_sets` row as the service selects it (`CHANGE_SET_COLUMNS`). */
export interface ChangeSetRow {
  id: string;
  kind: ChangeSetKind;
  title: string;
  reason: string | null;
  state: ChangeSetState;
  version: number;
  validated_at_revision: string | null;
  preview_hash: string | null;
  sensitive: boolean | null;
  sensitivity_reasons: string[];
  /** RTV-20 B3 (0163): an emergency set whose revision tills fetch before their next scan. */
  critical: boolean;
  revision_no: string | null;
  rolls_back_change_set_id: string | null;
  rolled_back_by_change_set_id: string | null;
  created_by_user_id: string;
  created_at: Date;
  submitted_by_user_id: string | null;
  submitted_at: Date | null;
  approved_by_user_id: string | null;
  approved_at: Date | null;
  published_by_user_id: string | null;
  published_at: Date | null;
  cancelled_by_user_id: string | null;
  cancelled_at: Date | null;
  rejected_by_user_id: string | null;
  rejected_at: Date | null;
  rejection_reason: string | null;
  /** For a `published` set: `scheduled` or `active` at read time (spec 042 §3); else null. */
  publication_status: "scheduled" | "active" | null;
  /** The keyset position, canonical UTC text with microseconds. */
  created_key: string;
}

/** The select list of a `ChangeSetRow`, from `change_sets c`. */
export const CHANGE_SET_COLUMNS = `c.id::text AS id, c.kind, c.title, c.reason, c.state, c.version,
       c.validated_at_revision::text AS validated_at_revision, c.preview_hash, c.sensitive, c.sensitivity_reasons, c.critical,
       c.revision_no::text AS revision_no, c.rolls_back_change_set_id::text AS rolls_back_change_set_id,
       (SELECT r.id::text FROM change_sets r
         WHERE r.tenant_id = c.tenant_id AND r.rolls_back_change_set_id = c.id AND r.revision_no IS NOT NULL
         LIMIT 1) AS rolled_back_by_change_set_id,
       c.created_by_user_id::text AS created_by_user_id, c.created_at,
       c.submitted_by_user_id::text AS submitted_by_user_id, c.submitted_at,
       c.approved_by_user_id::text AS approved_by_user_id, c.approved_at,
       c.published_by_user_id::text AS published_by_user_id, c.published_at,
       c.cancelled_by_user_id::text AS cancelled_by_user_id, c.cancelled_at,
       c.rejected_by_user_id::text AS rejected_by_user_id, c.rejected_at, c.rejection_reason,
       NULL::text AS publication_status,
       to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_key`;

interface ActorBody {
  readonly userId: string;
  readonly at: string;
}

export interface PriceChangeSetHeaderBody {
  readonly id: string;
  readonly kind: ChangeSetKind;
  readonly title: string;
  readonly reason: string | null;
  readonly state: ChangeSetState;
  readonly publicationStatus: "scheduled" | "active" | null;
  readonly version: number;
  readonly validatedAtRevision: number | null;
  readonly previewHash: string | null;
  readonly sensitive: boolean | null;
  readonly sensitivityReasons: readonly string[];
  readonly critical: boolean;
  readonly revisionNo: number | null;
  readonly rollsBackChangeSetId: string | null;
  readonly rolledBackByChangeSetId: string | null;
  readonly created: ActorBody;
  readonly submitted: ActorBody | null;
  readonly approved: ActorBody | null;
  readonly published: ActorBody | null;
  readonly cancelled: ActorBody | null;
  readonly lastRejection: { readonly userId: string; readonly at: string; readonly reason: string } | null;
}

export interface PriceChangeSetBody {
  readonly header: PriceChangeSetHeaderBody;
  readonly items: readonly PriceChangeItem[];
  /** The stored preview summary (`PreviewSummary`); null when not validated. */
  readonly summary: Readonly<Record<string, unknown>> | null;
}

/** `PublishPriceChangeSetResponse` (RT-1484 PR-10b). */
export interface PublishPriceChangeSetBody {
  readonly revisionNo: number;
  readonly changeSet: PriceChangeSetBody;
}

export interface PriceChangeSetPageBody {
  readonly items: readonly PriceChangeSetHeaderBody[];
  readonly nextCursor: string | null;
}

function actor(userId: string | null, at: Date | null): ActorBody | null {
  return userId === null || at === null ? null : { userId, at: at.toISOString() };
}

const toNumber = (v: string | null): number | null => (v === null ? null : Number(v));

/**
 * The header of a row. `publicationStatus` is computed at read time (spec 042 §3, RT-1484 PR-10b,
 * RT-1530): for a `published` set, `scheduled` until the earliest exact per-Store activation
 * instant, read in each targeted Store's live time zone, then `active`; null otherwise. The
 * service fills `publication_status` after the select (`price-change-set-publication-status.ts`).
 */
export function toHeaderBody(row: ChangeSetRow): PriceChangeSetHeaderBody {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    reason: row.reason,
    state: row.state,
    publicationStatus: row.publication_status,
    version: row.version,
    validatedAtRevision: toNumber(row.validated_at_revision),
    previewHash: row.preview_hash,
    sensitive: row.sensitive,
    sensitivityReasons: row.sensitivity_reasons,
    critical: row.critical,
    revisionNo: toNumber(row.revision_no),
    rollsBackChangeSetId: row.rolls_back_change_set_id,
    rolledBackByChangeSetId: row.rolled_back_by_change_set_id,
    created: { userId: row.created_by_user_id, at: row.created_at.toISOString() },
    submitted: actor(row.submitted_by_user_id, row.submitted_at),
    approved: actor(row.approved_by_user_id, row.approved_at),
    published: actor(row.published_by_user_id, row.published_at),
    cancelled: actor(row.cancelled_by_user_id, row.cancelled_at),
    lastRejection:
      row.rejected_by_user_id === null || row.rejected_at === null || row.rejection_reason === null
        ? null
        : { userId: row.rejected_by_user_id, at: row.rejected_at.toISOString(), reason: row.rejection_reason },
  };
}

// ---------------------------------------------------------------------------
// The list cursor
// ---------------------------------------------------------------------------

/** The continuation of `consoleListPriceChangeSets`: the last (createdAt, id) served and the filters. */
export interface ChangeSetListCursor {
  readonly createdKey: string;
  readonly id: string;
  readonly state: ChangeSetState | null;
  readonly kind: ChangeSetKind | null;
}

const ListCursorSchema = z
  .object({
    v: z.literal(1),
    c: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    k: z.string().uuid(),
    s: z.string().max(32).nullable(),
    n: z.string().max(32).nullable(),
  })
  .strict();

export function encodeChangeSetListCursor(cursor: ChangeSetListCursor): string {
  return encodeOpaque({ v: 1, c: cursor.createdKey, k: cursor.id, s: cursor.state, n: cursor.kind });
}

/** The cursor's payload, bound to the request's filters; anything else is a `ChangeSetListCursorError`. */
export function decodeChangeSetListCursor(
  raw: string,
  filters: { readonly state: ChangeSetState | null; readonly kind: ChangeSetKind | null },
): ChangeSetListCursor {
  const p = decodeOpaque(raw, ListCursorSchema, () => new ChangeSetListCursorError());
  // A real calendar instant (RT-1484 comment 17881, follow-up 1): `Date.parse` rolls `02-31`
  // over, Postgres refuses it with a 500.
  if (p.s !== filters.state || p.n !== filters.kind || !isRfc3339Instant(p.c)) {
    throw new ChangeSetListCursorError("the cursor belongs to another filter");
  }
  return { createdKey: p.c, id: p.k, state: filters.state, kind: filters.kind };
}
