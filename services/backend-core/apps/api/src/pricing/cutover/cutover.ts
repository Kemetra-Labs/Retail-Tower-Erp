/**
 * RTV-21 — the per-tenant cutover to the `pricing` authority (spec 044 §6.3, decision MC-8), in one
 * transaction:
 *
 *   1. The publish lock, without waiting; the authority row `FOR UPDATE`; freeze (`cutover_in_progress`),
 *      so a legacy price write waits on the row and is then refused or let through by the outcome.
 *   2. The final delta import at the transaction's time `T`.
 *   3. The full sweep at `T` and at the next future boundary. Anything but `equal` / `reason_only`, a
 *      wire-amount mismatch or a projection mismatch rolls everything back.
 *   4. Device readiness again, then one empty revision fanned out to every Store, the run row, the
 *      `pricing` authority with a fresh flip value, and the audit row.
 *
 * With `twoPhase` the freeze is committed first and a failure resets it (spec 044 §6.3, large tenants).
 */
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import { allStoreZones } from "../../stores";
import { runEquivalenceSweep, type SweepResult } from "../legacy-import/equivalence-sweep";
import { runLegacyImport } from "../legacy-import/legacy-import";
import { headRevision, lastImportInstant, lastImportRun, retailBook, type RetailBook } from "../legacy-import/legacy-import.repository";
import { tenantAuthority } from "../pricing-authority";
import { lockPricingPublish, tryLockPricingPublish } from "../pricing-publish-lock";
import { checkEvidence, type CutoverEvidence } from "./evidence";
import { runtimeConnections, sweepRows, TWO_PHASE_ROWS, unreadyDevices, type RuntimeRole } from "./readiness";
import {
  attempt,
  deadline,
  DryRun,
  flipValue,
  limitTransaction,
  lockAuthority,
  nextFlipValue,
  recordRun,
  Refusal,
  setAuthority,
  type Actor,
  type CutoverOutcome,
  type PricingRunner,
  type Queryable,
} from "./runs";

interface CutoverRequest {
  readonly actor: Actor;
  readonly evidence: CutoverEvidence;
  readonly rehearsalTenantId: string | null;
  /** The database roles the API and the worker connect as. */
  readonly runtimeRoles: readonly string[];
  /** Accept a runtime role with no open connection (its release cannot be checked). */
  readonly allowIdleRoles: boolean;
  readonly dryRun: boolean;
  readonly twoPhase: boolean;
  /** Continue a two-phase cutover whose freeze is already committed. */
  readonly resume: boolean;
  readonly maxSeconds: number;
}

/** The only Book a cutover accepts: what the till can sell (minor units of a two-decimal tax-inclusive price). */
function requireSellableBook(book: RetailBook | null): RetailBook {
  if (book === null || book.currencyCode !== "EGP" || book.taxPriceBasis !== "inclusive") {
    throw new Refusal("price_book_unsupported", { currencyCode: book?.currencyCode ?? null, taxPriceBasis: book?.taxPriceBasis ?? null });
  }
  return book;
}

async function requireReadyDevices(client: Queryable, tenantId: string): Promise<void> {
  const unready = await unreadyDevices(client, tenantId);
  if (unready.length > 0) throw new Refusal("devices_not_ready", { count: unready.length, devices: unready.slice(0, 20) });
}

/** No connected runtime process predates Pricing, and every named role was actually seen. */
async function requireCapableRuntime(client: Queryable, req: CutoverRequest): Promise<RuntimeRole[]> {
  const roles = await runtimeConnections(client, req.runtimeRoles);
  const unknown = roles.filter((r) => !r.exists).map((r) => r.role);
  if (unknown.length > 0) throw new Refusal("unknown_runtime_role", { roles: unknown });
  if (roles.some((r) => r.unmarked > 0)) throw new Refusal("runtime_not_pricing_capable", { roles });
  const idle = roles.filter((r) => r.connections === 0).map((r) => r.role);
  if (idle.length > 0 && !req.allowIdleRoles) throw new Refusal("runtime_role_not_connected", { roles: idle });
  return roles;
}

/** Step 1 of the spec: everything checked before the transaction that changes anything. Answers the flip value it saw. */
async function preflight(client: Queryable, req: CutoverRequest): Promise<string> {
  const { tenantId } = req.actor;
  const seen = await flipValue(client, tenantId);
  const authority = await tenantAuthority(client, tenantId);
  const expected = req.resume ? "cutover_in_progress" : "legacy";
  if (authority !== expected) throw new Refusal(req.resume ? "no_cutover_to_resume" : "authority_not_legacy", { authority });
  if ((await lastImportRun(client, tenantId)) === null) throw new Refusal("not_imported");
  requireSellableBook(await retailBook(client, tenantId));
  const flip = await client.query<{ at: Date | null }>(
    `SELECT max(finished_at) AS at FROM pricing_cutover_runs WHERE tenant_id = $1::uuid AND outcome = 'succeeded'`,
    [tenantId],
  );
  checkEvidence(req.evidence, { tenantId, rehearsalTenantId: req.rehearsalTenantId, lastFlipAt: flip.rows[0]?.at ?? null });
  await requireReadyDevices(client, tenantId);
  await requireCapableRuntime(client, req);
  const rows = await sweepRows(client, tenantId);
  if (rows > TWO_PHASE_ROWS && !req.twoPhase && !req.resume) throw new Refusal("two_phase_required", { sweepRows: rows, limit: TWO_PHASE_ROWS });
  return seen;
}

async function takePublishLock(client: Queryable, tenantId: string): Promise<void> {
  if (!(await tryLockPricingPublish(client, tenantId))) throw new Refusal("publish_lock_busy");
}

/** The sweep's counts, without its samples' size: what the run row keeps of it. */
function sweepSummary(result: Extract<SweepResult, { tenantId: string }>) {
  const passOf = (p: { counts: unknown; wireAmount: { mismatches: number }; projection: { mismatches: number }; samples: unknown }) => ({
    counts: p.counts,
    wireAmountMismatches: p.wireAmount.mismatches,
    projectionMismatches: p.projection.mismatches,
    samples: p.samples,
  });
  return { at: result.at, pairs: result.pairs, now: passOf(result), futureBoundary: result.futureBoundary === null ? null : passOf(result.futureBoundary) };
}

/** Steps 2 and 3: the final import and the sweep, at the transaction's time. */
async function importAndSweep(client: PoolClient, req: CutoverRequest, check: () => void) {
  const { tenantId } = req.actor;
  const book = requireSellableBook(await retailBook(client, tenantId));
  const run = (await lastImportRun(client, tenantId))!;
  const at = (await client.query<{ at: Date }>("SELECT transaction_timestamp() AS at")).rows[0]!.at;
  const last = await lastImportInstant(client, tenantId);
  if (last !== null && last.getTime() > at.getTime()) throw new Refusal("import_later_than_now", { lastImportAt: last.toISOString() });
  const imported = await runLegacyImport(client, {
    tenantId,
    inputs: { currencyCode: book.currencyCode, taxPriceBasis: "inclusive", referenceZone: run.referenceZone },
    actorUserId: req.actor.actorUserId,
    correlationId: req.actor.correlationId,
    at,
    dryRun: false,
    caller: "cutover",
  });
  if (imported.outcome === "refused") throw new Refusal(`import_${imported.reason}`, imported.detail);
  if (imported.exceptions.length > 0) throw new Refusal("import_exceptions", { count: imported.exceptions.length, exceptions: imported.exceptions.slice(0, 20) });
  check();
  const sweep = await runEquivalenceSweep(client, tenantId, imported.at, 20, { checkpoint: check });
  if ("refused" in sweep) throw new Refusal("not_imported");
  if (!sweep.cutoverReady) throw new Refusal("sweep_not_equal", sweepSummary(sweep));
  check();
  return { book, imported, sweep: sweepSummary(sweep) };
}

/** One revision with no price row, fanned out to every Store, inactive ones included: every till gets a pair to apply. */
async function publishFlipRevision(client: Queryable, actor: Actor, at: Date): Promise<{ revisionNo: number; stores: number }> {
  const { tenantId, actorUserId, correlationId } = actor;
  const changeSetId = newId();
  const revisionNo = ((await headRevision(client, tenantId)) ?? 0) + 1;
  await client.query(
    `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id)
     VALUES ($1, $2, 'pricing', 'legacy_import', 'Pricing cutover', 'draft', $3, $4)`,
    [changeSetId, tenantId, actorUserId, correlationId],
  );
  await client.query(
    `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, earliest_effective_at, correlation_id)
     VALUES ($1, $2, $3, $4, 'legacy_import', $5, $6, $7)`,
    [newId(), tenantId, revisionNo, changeSetId, actorUserId, at, correlationId],
  );
  await client.query(
    `UPDATE change_sets SET state = 'published', revision_no = $3, published_by_user_id = $4, published_at = now()
      WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [tenantId, changeSetId, revisionNo, actorUserId],
  );
  const stores = (await allStoreZones(client, tenantId)).map((s) => s.id);
  await client.query(
    `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id)
     SELECT $1::uuid, s, $2, $3::uuid, $4::uuid FROM unnest($5::uuid[]) AS s`,
    [tenantId, revisionNo, actorUserId, correlationId, stores],
  );
  return { revisionNo, stores: stores.length };
}

/** The evidence was checked, and the freeze made, in one epoch: another run since then ends this one. */
async function requireSameEpoch(client: Queryable, tenantId: string, epoch: string): Promise<void> {
  if ((await flipValue(client, tenantId)) !== epoch) throw new Refusal("authority_changed", { since: "preflight" });
}

/** Phase 1 of the two-phase switch: commit the freeze. Answers its flip value. */
async function freeze(client: PoolClient, req: CutoverRequest, seen: string): Promise<string> {
  await limitTransaction(client, req.maxSeconds);
  await takePublishLock(client, req.actor.tenantId);
  const authority = await lockAuthority(client, req.actor.tenantId);
  if (authority !== "legacy") throw new Refusal("authority_not_legacy", { authority });
  await requireSameEpoch(client, req.actor.tenantId, seen);
  const flipSequence = await nextFlipValue(client);
  await setAuthority(client, req.actor, {
    authority: "cutover_in_progress",
    flipSequence,
    runId: null,
    revisionNo: null,
    reason: "cutover started",
  });
  return flipSequence;
}

/**
 * Resets a committed freeze to `legacy` and answers the flip value it wrote. It waits for the publish
 * lock (bounded): giving up at once would leave the tenant frozen.
 */
async function unfreeze(client: PoolClient, actor: Actor, epoch?: string): Promise<string> {
  await client.query(`SELECT set_config('lock_timeout', '60s', true)`);
  await lockPricingPublish(client, actor.tenantId);
  const authority = await lockAuthority(client, actor.tenantId);
  if (authority !== "cutover_in_progress") throw new Refusal("no_cutover_to_abort", { authority });
  // A failed run resets only its own freeze, never one another operator made since.
  if (epoch !== undefined) await requireSameEpoch(client, actor.tenantId, epoch);
  const flipSequence = await nextFlipValue(client);
  await setAuthority(client, actor, { authority: "legacy", flipSequence, runId: null, revisionNo: null, reason: "cutover aborted" });
  return flipSequence;
}

export async function runCutover(runner: PricingRunner, req: CutoverRequest): Promise<CutoverOutcome> {
  const { actor } = req;
  const runId = newId();
  const committedFreeze = !req.dryRun && (req.resume || req.twoPhase);
  const a = { kind: "cutover" as const, actor, runner, runId, record: !req.dryRun };
  let epoch = "";
  const before = await attempt(a, async (client) => {
    epoch = await preflight(client, req);
    if (committedFreeze && !req.resume) epoch = await freeze(client, req, epoch);
    return {};
  });
  if (before.outcome !== "succeeded") return before;

  const startedAt = new Date();
  return attempt(
    a,
    async (client) => {
      const check = deadline(req.maxSeconds);
      await limitTransaction(client, req.maxSeconds);
      await takePublishLock(client, actor.tenantId);
      const authority = await lockAuthority(client, actor.tenantId);
      const expected = committedFreeze ? "cutover_in_progress" : "legacy";
      if (authority !== expected) throw new Refusal("authority_changed", { authority, expected });
      await requireSameEpoch(client, actor.tenantId, epoch);
      if (!committedFreeze) {
        // Uncommitted: seen by this transaction only, and it makes a legacy price write wait for the outcome.
        await client.query(`UPDATE tenant_pricing_authority SET authority = 'cutover_in_progress' WHERE tenant_id = $1::uuid`, [actor.tenantId]);
      }
      const { book, imported, sweep } = await importAndSweep(client, req, check);
      await requireReadyDevices(client, actor.tenantId);
      // The statistics view is a snapshot per transaction; clear it so this look is a new one.
      await client.query("SELECT pg_stat_clear_snapshot()");
      const runtime = await requireCapableRuntime(client, req);
      const published = await publishFlipRevision(client, actor, imported.at);
      const report = {
        evidence: req.evidence,
        priceBookId: book.id,
        importRunId: imported.runId,
        importCounts: imported.counts,
        sweep,
        flipRevisionNo: published.revisionNo,
        stores: published.stores,
        twoPhase: committedFreeze,
        runtimeRoles: runtime,
      };
      check();
      if (req.dryRun) throw new DryRun(report);
      const flipSequence = await nextFlipValue(client);
      await recordRun(client, actor, { id: runId, kind: "cutover", outcome: "succeeded", startedAt, revisionNo: published.revisionNo, flipSequence, report });
      await setAuthority(client, actor, { authority: "pricing", flipSequence, runId, revisionNo: published.revisionNo, reason: "cutover" });
      // Again as the last statement: only the COMMIT follows.
      check();
      return report;
    },
    committedFreeze ? (client) => unfreeze(client, actor, epoch) : undefined,
  );
}

/** Ends a committed two-phase freeze that will not be resumed. */
export async function abortCutover(runner: PricingRunner, actor: Actor): Promise<CutoverOutcome> {
  const runId = newId();
  const startedAt = new Date();
  return attempt({ kind: "cutover", actor, runner, runId, record: true }, async (client) => {
    const flipSequence = await unfreeze(client, actor);
    const report = { reason: "aborted_by_operator" };
    await recordRun(client, actor, { id: runId, kind: "cutover", outcome: "aborted", startedAt, revisionNo: null, flipSequence, report });
    return report;
  });
}
