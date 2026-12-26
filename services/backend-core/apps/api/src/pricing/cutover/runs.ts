/**
 * RTV-21 — what the cutover (spec 044 §6.3) and the rollback R1 (§8.2) share: the transaction runner
 * the CLI hands in, the one writer of the tenant's authority row, the run row of every attempt, and
 * the handling of a COMMIT whose answer never came.
 */
import { isCommitOutcomeUnknown } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../../audit";
import { tenantAuthority } from "../pricing-authority";

export type Queryable = Pick<PoolClient, "query">;

/** One transaction under the tenant pin and `app.system_privilege = 'pricing_legacy_import'`. */
export type PricingRunner = <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>;

type RunKind = "cutover" | "rollback";

export interface Actor {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly correlationId: string;
}

/** What a run ends as. `dry_run` wrote nothing; `unknown` means the COMMIT's answer never came. */
export interface CutoverOutcome {
  readonly outcome: "succeeded" | "dry_run" | "refused" | "failed" | "unknown";
  readonly runId: string | null;
  readonly reason: string | null;
  readonly report: Readonly<Record<string, unknown>>;
}

/** A check that stops a run: the transaction rolls back and the run row records why. */
export class Refusal extends Error {
  constructor(
    readonly reason: string,
    readonly detail: Readonly<Record<string, unknown>> = {},
  ) {
    super(reason);
  }
}

/** Ends a dry run: the transaction rolls back with the report it built. */
export class DryRun extends Error {
  constructor(readonly report: Readonly<Record<string, unknown>>) {
    super("dry run");
  }
}

/** A fresh value of the change-log sequence: catalogue cursors carry it, so each flip forces a new snapshot. */
export async function nextFlipValue(client: Queryable): Promise<string> {
  const r = await client.query<{ v: string }>(`SELECT nextval(pg_get_serial_sequence('catalog_change_log', 'sequence'))::text AS v`);
  return r.rows[0]!.v;
}

interface AuthorityChange {
  readonly authority: "legacy" | "cutover_in_progress" | "pricing";
  readonly flipSequence: string;
  readonly runId: string | null;
  readonly revisionNo: number | null;
  readonly reason: string;
}

/** The only write of the authority row. The operator role passes RLS for every tenant, so the tenant is named. */
export async function setAuthority(client: Queryable, actor: Actor, change: AuthorityChange): Promise<void> {
  const r = await client.query(
    `UPDATE tenant_pricing_authority
        SET authority = $2, authority_flip_sequence = $3::bigint, run_id = COALESCE($4::uuid, run_id), changed_in_revision = $5::bigint,
            reason = $6, changed_at = now(), changed_by_user_id = $7::uuid
      WHERE tenant_id = $1::uuid`,
    [actor.tenantId, change.authority, change.flipSequence, change.runId, change.revisionNo, change.reason, actor.actorUserId],
  );
  if (r.rowCount !== 1) throw new Error(`pricing authority: expected one row for tenant ${actor.tenantId}, changed ${r.rowCount ?? 0}`);
  await insertAuditRowInTransaction(client, {
    tenantId: actor.tenantId,
    actorUserId: actor.actorUserId,
    storeId: null,
    action: "pricing.authority.changed",
    targetType: "tenant",
    targetId: actor.tenantId,
    requestId: actor.correlationId,
    metadata: { authority: change.authority, authority_flip_sequence: change.flipSequence, run_id: change.runId, revision_no: change.revisionNo },
  });
}

/**
 * The flip value of the tenant's authority row. Every freeze, abort, cutover and rollback writes a new
 * one, so an unchanged value proves no other run acted in between.
 */
export async function flipValue(client: Queryable, tenantId: string): Promise<string> {
  const r = await client.query<{ v: string }>(
    `SELECT authority_flip_sequence::text AS v FROM tenant_pricing_authority WHERE tenant_id = $1::uuid`,
    [tenantId],
  );
  return r.rows[0]?.v ?? "";
}

/** Locks the tenant's authority row until the transaction ends and answers its value. */
export async function lockAuthority(client: Queryable, tenantId: string): Promise<string> {
  const r = await client.query<{ authority: string }>(
    `SELECT authority FROM tenant_pricing_authority WHERE tenant_id = $1::uuid FOR UPDATE`,
    [tenantId],
  );
  if (r.rows.length !== 1) throw new Refusal("authority_row_missing", { rows: r.rows.length });
  return r.rows[0]!.authority;
}

interface RunRow {
  readonly id: string;
  readonly kind: RunKind;
  readonly outcome: "succeeded" | "aborted";
  readonly startedAt: Date;
  readonly revisionNo: number | null;
  readonly flipSequence: string | null;
  readonly report: Readonly<Record<string, unknown>>;
}

export async function recordRun(client: Queryable, actor: Actor, run: RunRow): Promise<void> {
  await client.query(
    `INSERT INTO pricing_cutover_runs (id, tenant_id, kind, outcome, started_at, finished_at, revision_no, authority_flip_sequence,
                                       report, created_by_user_id, correlation_id)
     VALUES ($1, $2, $3, $4, $5, GREATEST(clock_timestamp(), $5::timestamptz), $6, $7::bigint, $8::jsonb, $9, $10)`,
    [run.id, actor.tenantId, run.kind, run.outcome, run.startedAt, run.revisionNo, run.flipSequence, JSON.stringify(run.report), actor.actorUserId, actor.correlationId],
  );
}

/** The run's deadline: a long transaction delays the catalogue deltas of every tenant. */
export function deadline(maxSeconds: number, startedMs: number = Date.now()): () => void {
  return () => {
    if (Date.now() - startedMs > maxSeconds * 1000) throw new Refusal("max_seconds_exceeded", { maxSeconds });
  };
}

/** Sets the statement and lock timeouts of this transaction. */
export async function limitTransaction(client: Queryable, maxSeconds: number): Promise<void> {
  await client.query(`SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', '5s', true)`, [`${maxSeconds}s`]);
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Attempt {
  readonly kind: RunKind;
  readonly actor: Actor;
  readonly runner: PricingRunner;
  /** The run id `work` records on success. */
  readonly runId: string;
  /** False for a dry run: it leaves no row whatever happens. */
  readonly record: boolean;
}

/**
 * Runs `work` in one transaction and turns every end into an outcome. A refusal or an error writes an
 * `aborted` run row in its own transaction, after `onAbort` (the two-phase reset). A COMMIT that got
 * no answer is looked up by the run id and never recorded as aborted.
 */
export async function attempt(
  a: Attempt,
  work: (client: PoolClient) => Promise<Readonly<Record<string, unknown>>>,
  onAbort?: (client: PoolClient, report: Readonly<Record<string, unknown>>) => Promise<string>,
): Promise<CutoverOutcome> {
  const startedAt = new Date();
  try {
    const report = await a.runner(work);
    return { outcome: "succeeded", runId: a.runId, reason: null, report };
  } catch (err) {
    if (err instanceof DryRun) return { outcome: "dry_run", runId: null, reason: null, report: err.report };
    if (isCommitOutcomeUnknown(err)) return await afterUnknownCommit(a, messageOf(err));
    const refused = err instanceof Refusal;
    const reason = refused ? err.reason : "error";
    const report = refused ? { reason, detail: err.detail } : { reason, detail: { message: messageOf(err) } };
    if (!a.record) return { outcome: refused ? "refused" : "failed", runId: null, reason, report };
    const runId = newId();
    const record = (extra: Record<string, unknown>, reset: typeof onAbort) =>
      a.runner(async (client) => {
        const flipSequence = reset === undefined ? null : await reset(client, report);
        await recordRun(client, a.actor, { id: runId, kind: a.kind, outcome: "aborted", startedAt, revisionNo: null, flipSequence, report: { ...report, ...extra } });
      });
    try {
      await record({}, onAbort);
    } catch (second) {
      return await afterFailedReset(a, { runId, reason, report, frozen: onAbort !== undefined }, second, record);
    }
    return { outcome: refused ? "refused" : "failed", runId, reason, report };
  }
}

interface FailedAttempt {
  readonly runId: string;
  readonly reason: string;
  readonly report: Readonly<Record<string, unknown>>;
  /** A committed freeze had to be reset. */
  readonly frozen: boolean;
}

/**
 * The reset or its run row failed. Its COMMIT may still have happened, so the row is looked up first; the
 * run is then recorded without the reset, saying whether the tenant is still frozen.
 */
async function afterFailedReset(
  a: Attempt,
  failed: FailedAttempt,
  error: unknown,
  record: (extra: Record<string, unknown>, reset: undefined) => Promise<void>,
): Promise<CutoverOutcome> {
  const { runId, reason, report } = failed;
  let authority: string | null;
  try {
    const found = await a.runner(async (client) => ({
      run: (await client.query(`SELECT 1 FROM pricing_cutover_runs WHERE tenant_id = $1::uuid AND id = $2::uuid`, [a.actor.tenantId, runId])).rows.length,
      authority: await tenantAuthority(client, a.actor.tenantId),
    }));
    if (found.run > 0) return { outcome: "failed", runId, reason, report };
    authority = found.authority;
  } catch {
    authority = null;
  }
  const stillFrozen =
    !failed.frozen || (authority !== null && authority !== "cutover_in_progress")
      ? {}
      : { stillFrozen: authority === null ? "unknown: run `status`" : "run `resume` or `abort`" };
  const stuck = { ...stillFrozen, resetError: messageOf(error) };
  try {
    await record(stuck, undefined);
  } catch (second) {
    return { outcome: "failed", runId: null, reason, report: { ...report, ...stuck, runRowError: messageOf(second) } };
  }
  return { outcome: "failed", runId, reason, report: { ...report, ...stuck } };
}

async function afterUnknownCommit(a: Attempt, message: string): Promise<CutoverOutcome> {
  try {
    const found = await a.runner(async (client) => {
      // This id is written only by the attempt's own transaction: found means it committed, an abort included.
      const r = await client.query<{ report: Record<string, unknown> }>(
        `SELECT report FROM pricing_cutover_runs WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [a.actor.tenantId, a.runId],
      );
      return { run: r.rows[0], authority: await tenantAuthority(client, a.actor.tenantId) };
    });
    if (found.run !== undefined) return { outcome: "succeeded", runId: a.runId, reason: null, report: found.run.report };
    return { outcome: "unknown", runId: a.runId, reason: "commit_outcome_unknown", report: { message, authority: found.authority } };
  } catch (err) {
    return { outcome: "unknown", runId: a.runId, reason: "commit_outcome_unknown", report: { message, lookupError: messageOf(err) } };
  }
}
