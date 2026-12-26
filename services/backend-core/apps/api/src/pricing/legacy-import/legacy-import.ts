/**
 * RT-1485 PR-16a-2a / PR-16a-2b — the repeatable legacy price import (spec 044 §4.1–§4.4), run in
 * ONE transaction by the operator CLI (`cli/pricing-legacy-import.ts`). Order:
 *
 *   1. The tenant's pricing publish lock (spec 042 §8), first.
 *   2. Watermark (§4.3 step 2): the tenant's `catalog_change_log` head, read before any legacy
 *      price, and the import instant.
 *   3. Refusals, before any write: authority not `legacy` (§4.3; the cutover caller of PR-16b does
 *      not exist yet, so `cutover_in_progress` is refused too); a non-empty `price_history`; the
 *      planner's refusals (multi-currency tenant, currency mismatch, no reference zone); an
 *      existing Book whose currency or tax basis differs from the declared MC-10 inputs; and a
 *      tenant with any revision that is not a legacy import (authored under the RT-1484
 *      allowlist, or the R1 case of §8.2, which arrives with PR-16b's cutover and rollback).
 *   4. The §4.3 diff (`legacy-import-delta.ts`) of the planned legacy state against every active
 *      event of the Book: unchanged, new, changed, gone, and the rows legacy cannot express.
 *   5. Writes: the Book and default Zone when missing (§4.1); when the diff is not empty, ONE
 *      `legacy_import` set and revision (`head + 1`; migration 0162) with its ended and cancelled
 *      rows, carried-forward heads, new events, fan-out and superseded sets. An empty diff writes
 *      no revision (a repeat run is a no-op), and a tenant with no price gets its Book only.
 *   6. The run row (§4.3 step 5) with the counts by outcome, and the audit rows:
 *      `pricing.price_book.created` when the Book was created here, `pricing.change_set.published`
 *      when a revision was, `pricing.change_set.superseded` for each set it completed superseding.
 *
 * Deliberate gaps, each refused rather than guessed: MC-3 history import (a non-empty
 * `price_history` refuses) and the cutover caller (PR-16b). Nothing runs this on a real tenant
 * before the PR-03E census is attached to RT-1485.
 */
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../../audit";
import { catalogChangeLogHead, legacyPriceHistoryCount, readLegacyPrices } from "../../catalog";
import { allStoreZones } from "../../stores";
import { lockPricingPublish } from "../pricing-publish-lock";
import { isEmptyDelta, planLegacyDelta, type BookEvent, type DeltaPlan, type KeyOutcome } from "./legacy-import-delta";
import { planLegacyImport, type ImportException, type ImportInputs, type PlannedEvent, type RefusalReason } from "./legacy-import-plan";
import {
  activeBookEvents,
  createRetailBook,
  hasSucceededCutover,
  headRevision,
  lastImportInstant,
  nonImportRevisions,
  publishLegacyImport,
  recordImportRun,
  retailBook,
  tenantAuthority,
  type RetailBook,
  type Writer,
} from "./legacy-import.repository";

type Queryable = Pick<PoolClient, "query">;

interface LegacyImportRequest {
  readonly tenantId: string;
  readonly inputs: ImportInputs;
  /** The operator who runs the import: `created_by_user_id` and the audit actor. */
  readonly actorUserId: string;
  readonly correlationId: string;
  /** The import instant `T` (§4.2). */
  readonly at: Date;
  /** Plan and check only: no write at all. */
  readonly dryRun: boolean;
  /**
   * RTV-21: set by the cutover and the rollback procedures only. `cutover` runs under the frozen
   * `cutover_in_progress` state it just set; `rollback` runs after it set `legacy` again.
   */
  readonly caller?: "cutover" | "rollback";
}

type LegacyImportRefusal =
  | RefusalReason
  | "authority_not_legacy"
  | "price_history_present"
  | "price_book_mismatch"
  | "tenant_has_pricing_revisions";

interface ImportCounts {
  /** The planned legacy state: accepted rows by scope, and the §4.4 exceptions. */
  readonly bookEvents: number;
  readonly storeEvents: number;
  readonly zeroPrice: number;
  readonly notRepresentable: number;
  /** The §4.3 diff: keys by outcome, and the rows this run ends or writes. */
  readonly keys: Readonly<Record<KeyOutcome, number>>;
  readonly superseded: number;
  readonly cancelled: number;
  readonly carriedForward: number;
  readonly written: number;
}

export type LegacyImportResult =
  | { readonly outcome: "refused"; readonly reason: LegacyImportRefusal; readonly detail: Readonly<Record<string, unknown>> }
  | {
      readonly outcome: "imported" | "no_change" | "dry_run";
      readonly revisionNo: number | null;
      readonly priceBookId: string | null;
      readonly bookCreated: boolean;
      readonly runId: string | null;
      readonly changeLogSequence: number;
      readonly counts: ImportCounts;
      readonly exceptions: readonly ImportException[];
      /** The zone of the book-event starts: the westernmost Store zone, or the reference zone (MC-1). */
      readonly bookZone: string;
      readonly referenceZone: string | null;
      /** The import instant used, and the ids of the future-dated events this run cancelled. */
      readonly at: Date;
      readonly cancelledEventIds: readonly string[];
    };

const refused = (reason: LegacyImportRefusal, detail: Record<string, unknown> = {}): LegacyImportResult => ({ outcome: "refused", reason, detail });

function countsOf(events: readonly PlannedEvent[], exceptions: readonly ImportException[], delta: DeltaPlan): ImportCounts {
  return {
    bookEvents: events.filter((e) => e.scope === "book").length,
    storeEvents: events.filter((e) => e.scope === "store").length,
    zeroPrice: exceptions.filter((x) => x.cls === "zero_price").length,
    notRepresentable: exceptions.filter((x) => x.cls === "not_representable").length,
    keys: delta.outcomes,
    superseded: delta.supersede.length,
    cancelled: delta.cancel.length,
    carriedForward: delta.heads.length,
    written: delta.events.length,
  };
}

const prefixed = (prefix: string, o: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [`${prefix}${k}`, v]));

async function audit(client: Queryable, w: Writer, action: string, targetType: string, targetId: string, metadata: Record<string, unknown>): Promise<void> {
  await insertAuditRowInTransaction(client, {
    tenantId: w.tenantId,
    actorUserId: w.actorUserId,
    storeId: null,
    action,
    targetType,
    targetId,
    requestId: w.correlationId,
    metadata: { source: "legacy_import", ...metadata },
  });
}

/** What the checks hand to the writes: the accepted plan, its diff, the existing Book and the head revision. */
interface Checked {
  readonly events: readonly PlannedEvent[];
  readonly exceptions: readonly ImportException[];
  readonly existing: RetailBook | null;
  readonly head: number | null;
  readonly bookZone: string;
  readonly active: readonly BookEvent[];
  readonly delta: DeltaPlan;
}

/** Steps 3 and 4 (order of the header): every refusal, before any write, then the diff. */
async function check(client: Queryable, req: LegacyImportRequest): Promise<Checked | LegacyImportResult> {
  const { tenantId, inputs } = req;
  const authority = await tenantAuthority(client, tenantId);
  const expected = req.caller === "cutover" ? "cutover_in_progress" : "legacy";
  if (authority !== expected) return refused("authority_not_legacy", { authority });
  const history = await legacyPriceHistoryCount(client, tenantId);
  if (history > 0) return refused("price_history_present", { rows: history });
  const stores = await allStoreZones(client, tenantId);
  const plan = planLegacyImport(await readLegacyPrices(client, tenantId), inputs, stores, req.at);
  if (plan.kind === "refused") return refused(plan.reason, { currencies: plan.currencies });
  const existing = await retailBook(client, tenantId);
  if (existing !== null && (existing.currencyCode !== inputs.currencyCode || existing.taxPriceBasis !== inputs.taxPriceBasis)) {
    return refused("price_book_mismatch", { currencyCode: existing.currencyCode, taxPriceBasis: existing.taxPriceBasis });
  }
  const head = await headRevision(client, tenantId);
  if (head !== null) {
    const authored = await nonImportRevisions(client, tenantId);
    // Authored revisions are expected once a tenant has been on Pricing: the rollback itself, and any
    // import or cutover after it, reconciles against them (spec 044 §8.3).
    const beenOnPricing = req.caller === "rollback" || (await hasSucceededCutover(client, tenantId));
    if (existing === null || (authored > 0 && !beenOnPricing)) return refused("tenant_has_pricing_revisions", { head, nonImportRevisions: authored });
  }
  const active = existing === null ? [] : await activeBookEvents(client, tenantId, existing.id);
  const delta = planLegacyDelta(plan.events, active, {
    at: req.at,
    bookCurrency: inputs.currencyCode,
    bookZone: plan.bookZone,
    storeZones: new Map(stores.map((s) => [s.id, s.timezone])),
  });
  return { events: plan.events, exceptions: plan.exceptions, existing, head, bookZone: plan.bookZone, active, delta };
}

/** Step 5 and the audit rows of step 6: the Book when missing, one revision when the diff is not empty. */
async function write(client: Queryable, w: Writer, inputs: ImportInputs, c: Checked, counts: ImportCounts): Promise<{ book: RetailBook; revisionNo: number | null }> {
  const book = c.existing ?? (await createRetailBook(client, w, inputs));
  if (c.existing === null) {
    await audit(client, w, "pricing.price_book.created", "price_book", book.id, {
      price_book_id: book.id,
      default_price_zone_id: book.defaultZoneId,
      code: "RETAIL",
      currency_code: book.currencyCode,
      tax_price_basis: book.taxPriceBasis,
    });
  }
  if (isEmptyDelta(c.delta)) return { book, revisionNo: null };
  const publication = await publishLegacyImport(client, w, book, c.head, c.delta, c.active);
  await audit(client, w, "pricing.change_set.published", "price_change_set", publication.changeSetId, {
    change_set_id: publication.changeSetId,
    kind: "legacy_import",
    revision_no: publication.revisionNo,
    fan_out_store_count: publication.fanOutStores,
    book_event_count: counts.bookEvents,
    store_event_count: counts.storeEvents,
    exception_count: c.exceptions.length,
    keys: counts.keys,
    superseded_event_count: counts.superseded,
    cancelled_event_count: counts.cancelled,
    carried_forward_count: counts.carriedForward,
    written_event_count: counts.written,
    book_zone: c.bookZone,
    reference_zone: inputs.referenceZone,
  });
  for (const set of publication.supersededSets) {
    await audit(client, w, "pricing.change_set.superseded", "price_change_set", set.id, {
      change_set_id: set.id,
      kind: set.kind,
      version: set.version,
      preview_hash: set.previewHash,
      reason_present: set.reasonPresent,
      superseded_in_revision: publication.revisionNo,
    });
  }
  return { book, revisionNo: publication.revisionNo };
}

/** Runs the import on `client`, already inside the tenant's `pricing_legacy_import` transaction. */
export async function runLegacyImport(client: Queryable, request: LegacyImportRequest): Promise<LegacyImportResult> {
  await lockPricingPublish(client, request.tenantId);
  // The caller took `at` before the lock. A run that waited behind a later one must not import at an
  // earlier instant than that run did (its rows would read as future-dated, be cancelled and be
  // rewritten earlier): import instants only move forward.
  const last = await lastImportInstant(client, request.tenantId);
  const req = last !== null && last.getTime() > request.at.getTime() ? { ...request, at: last } : request;
  // §4.3 step 2 before step 3: the watermark is read before any legacy price, so a change committed
  // in between is above it (an `import_lag` mismatch, §5.3), never below it.
  const changeLogSequence = await catalogChangeLogHead(client, req.tenantId);
  const checked = await check(client, req);
  if ("outcome" in checked) return checked;
  const counts = countsOf(checked.events, checked.exceptions, checked.delta);
  const base = {
    counts,
    exceptions: checked.exceptions,
    changeLogSequence,
    bookZone: checked.bookZone,
    referenceZone: req.inputs.referenceZone,
    at: req.at,
    cancelledEventIds: checked.delta.cancel,
  };
  if (req.dryRun) return { outcome: "dry_run", revisionNo: null, priceBookId: checked.existing?.id ?? null, bookCreated: false, runId: null, ...base };

  const w: Writer = { tenantId: req.tenantId, actorUserId: req.actorUserId, correlationId: req.correlationId };
  const { book, revisionNo } = await write(client, w, req.inputs, checked, counts);
  const outcome = revisionNo === null ? "no_change" : "imported";
  const runId = newId();
  // MC-10: the declared inputs are recorded with the run (the zones are in no other column).
  const { keys, ...flat } = counts;
  const recorded = { ...flat, ...prefixed("keys_", keys), outcome, bookZone: checked.bookZone, referenceZone: req.inputs.referenceZone ?? "" };
  await recordImportRun(client, w, { id: runId, at: req.at, changeLogSequence, revisionNo, counts: recorded });
  return { outcome, revisionNo, priceBookId: book.id, bookCreated: checked.existing === null, runId, ...base };
}
