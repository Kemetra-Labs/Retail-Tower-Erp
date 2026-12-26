#!/usr/bin/env node
/**
 * pricing-equivalence-sweep — Jira RT-1485 (spec 044 PR-11 core, PR-V1 evidence). Read-only operator
 * CLI: the §5 legacy-versus-Pricing equivalence sweep of ONE imported tenant, at the current instant.
 * It prints counts by §5.3 class, the wire-amount check, the pass at the next future event
 * boundary when one exists, whether the cutover classes are empty, and the first pairs of each
 * non-equal class (ids and statuses only, no price, no name; §XIV). It writes nothing, serves nothing
 * and switches nothing. The shadow on read-down and its metric are PR-11's runtime half (RTV-19).
 *
 *   node dist/cli/pricing-equivalence-sweep.js run --tenant <uuid> [--sample <1..200>] [--json]
 *   node dist/cli/pricing-equivalence-sweep.js nightly --tenants <uuid,uuid,...> [--sample <1..200>]
 *
 * `nightly` (RTV-19 A1b, spec 044 §5.1 / MC-7 step 2) sweeps each listed tenant in its own transaction
 * under its own tenant pin and prints one JSON line per tenant: the sweep report plus
 * `shadowWindowOk` (no class of `BLOCKS_SHADOW_WINDOW` in either pass), a refusal, or the error
 * message. One tenant's failure never stops the others. The tenants are listed by the caller (the
 * schedule): listing every imported tenant would need a cross-tenant read the domain role does not
 * have (`pricing_import_runs` has a tenant-only policy, and the platform-admin allowlist only
 * shrinks). Exit code: 1 if any tenant failed, else 4 if any blocks a cutover, else 3 if any was
 * never imported, else 0.
 *
 * Environment: DATABASE_URL (the domain role). One REPEATABLE READ, READ ONLY transaction under the
 * tenant pin (RLS); no system privilege. Exit codes: 0 no cutover-blocking class · 1 failed · 2 usage · 3 refused (not
 * imported) · 4 cutover-blocking pairs found.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool, type PoolConfig } from "pg";

import { BLOCKS_SHADOW_WINDOW, runEquivalenceSweep, tenantAuthority, type SweepResult } from "../pricing";
import { readFlags } from "./cli-flags";

export const SWEEP_EXIT = { ok: 0, failed: 1, usage: 2, refused: 3, blocked: 4 } as const;
export const SWEEP_USAGE =
  "usage: pricing-equivalence-sweep run --tenant <uuid> [--sample <1..200>] [--json]\n" +
  "       pricing-equivalence-sweep nightly --tenants <uuid,uuid,...> [--sample <1..200>]";

export interface SweepArgs {
  readonly tenantId: string;
  readonly sample: number;
  readonly json: boolean;
  /** RTV-21: the nightly shadow compares legacy tenants only; after a cutover the legacy columns are frozen. */
  readonly legacyOnly?: boolean;
}

export interface NightlyArgs {
  readonly tenantIds: readonly string[];
  readonly sample: number;
}

export interface SweepCliIo {
  readonly out: (line: string) => void;
  readonly run: (args: SweepArgs) => Promise<SweepResult | SweepSkipped>;
}

/** A tenant the nightly run leaves alone (its authority is not `legacy`). */
interface SweepSkipped {
  readonly skipped: "not_legacy";
  readonly authority: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readSample(flags: ReadonlyMap<string, string>): number | null {
  const text = flags.get("--sample") ?? "20";
  const sample = /^\d{1,3}$/.test(text) ? Number(text) : 0;
  return sample >= 1 && sample <= 200 ? sample : null;
}

export function parseSweepArgs(argv: readonly string[]): SweepArgs | null {
  const [command, ...rest] = argv;
  if (command !== "run") return null;
  const flags = readFlags(rest, new Set(["--tenant", "--sample"]), new Set(["--json"]));
  if (flags === null) return null;
  const tenantId = flags.get("--tenant") ?? "";
  const sample = readSample(flags);
  if (!UUID.test(tenantId) || sample === null) return null;
  return { tenantId: tenantId.toLowerCase(), sample, json: flags.has("--json") };
}

/** `nightly --tenants a,b,c`: distinct, lower-cased tenant ids, at least one. */
export function parseNightlyArgs(argv: readonly string[]): NightlyArgs | null {
  const [command, ...rest] = argv;
  if (command !== "nightly") return null;
  const flags = readFlags(rest, new Set(["--tenants", "--sample"]));
  if (flags === null) return null;
  const ids = (flags.get("--tenants") ?? "").split(",").map((id) => id.trim().toLowerCase());
  const sample = readSample(flags);
  if (ids.some((id) => !UUID.test(id)) || sample === null) return null;
  return { tenantIds: [...new Set(ids)], sample };
}

type CheckReport = Extract<SweepResult, { tenantId: string }>["wireAmount"];

/** The lines of one check of one pass, under its label; `mismatch` names each sample. */
function printCheck(io: SweepCliIo, label: string, mismatch: string, check: CheckReport): void {
  io.out(`${label}: ${check.checked} pairs checked, ${check.mismatches} mismatches`);
  for (const s of check.samples) io.out(`  ${mismatch}: store ${s.store} product ${s.productId} (legacy ${s.legacy}, pricing ${s.pricing})`);
}

/**
 * RTV-19 A1b: one JSON line per tenant, each tenant swept on its own (a failure is reported and the
 * next tenant still runs). `shadowWindowOk` is the MC-7 step 2 nightly rule: no pair of a class in
 * `BLOCKS_SHADOW_WINDOW` and no projection mismatch (§5.2), in either pass.
 */
async function runNightly(args: NightlyArgs, io: SweepCliIo): Promise<number> {
  let failed = false;
  let blocked = false;
  let refused = false;
  for (const tenantId of args.tenantIds) {
    let result: SweepResult | SweepSkipped;
    try {
      result = await io.run({ tenantId, sample: args.sample, json: true, legacyOnly: true });
    } catch (err) {
      failed = true;
      io.out(JSON.stringify({ tenantId, error: err instanceof Error ? err.message : String(err) }));
      continue;
    }
    if ("skipped" in result) {
      io.out(JSON.stringify({ tenantId, ...result }));
      continue;
    }
    if ("refused" in result) {
      refused = true;
      io.out(JSON.stringify({ tenantId, ...result }));
      continue;
    }
    blocked ||= !result.cutoverReady;
    const passes = result.futureBoundary === null ? [result] : [result, result.futureBoundary];
    const shadowWindowOk = passes.every(
      (pass) => pass.projection.mismatches === 0 && [...BLOCKS_SHADOW_WINDOW].every((cls) => pass.counts[cls] === 0),
    );
    io.out(JSON.stringify({ ...result, shadowWindowOk }));
  }
  if (failed) return SWEEP_EXIT.failed;
  if (blocked) return SWEEP_EXIT.blocked;
  return refused ? SWEEP_EXIT.refused : SWEEP_EXIT.ok;
}

export async function runSweepCli(argv: readonly string[], io: SweepCliIo): Promise<number> {
  const nightly = parseNightlyArgs(argv);
  if (nightly !== null) return runNightly(nightly, io);
  const args = parseSweepArgs(argv);
  if (args === null) {
    io.out(SWEEP_USAGE);
    return SWEEP_EXIT.usage;
  }
  const result = await io.run(args);
  if ("skipped" in result) throw new Error("only the nightly run skips a tenant");
  if (args.json) io.out(JSON.stringify(result));
  if ("refused" in result) {
    if (!args.json) io.out(`refused: ${result.refused} (run pricing-legacy-import first)`);
    return SWEEP_EXIT.refused;
  }
  if (!args.json) {
    const c = result.counts;
    io.out(`tenant ${result.tenantId} at ${result.at}, revision ${result.headRevision ?? "none"}, watermark ${result.watermark}`);
    io.out(`pairs: ${result.pairs} (${result.stores} stores + book layer in ${result.bookZone ?? "no zone"} × ${result.products} products)`);
    io.out(`equal ${c.equal} · reason_only ${c.reason_only} · import_lag ${c.import_lag} · blocked_exception ${c.blocked_exception} · unexplained ${c.unexplained}`);
    for (const s of result.samples) io.out(`  ${s.cls}: store ${s.store} product ${s.productId} (legacy ${s.legacy}, pricing ${s.pricing})`);
    printCheck(io, "wire amount", "wire_amount_mismatch", result.wireAmount);
    printCheck(io, "projection", "projection_mismatch", result.projection);
    if (result.futureBoundary !== null) {
      const f = result.futureBoundary;
      const fc = f.counts;
      io.out(`next future event boundary ${f.at}: equal ${fc.equal} · reason_only ${fc.reason_only} · import_lag ${fc.import_lag} · blocked_exception ${fc.blocked_exception} · unexplained ${fc.unexplained}`);
      for (const s of f.samples) io.out(`  ${s.cls}: store ${s.store} product ${s.productId} (legacy ${s.legacy}, pricing ${s.pricing})`);
      printCheck(io, "wire amount at the boundary", "wire_amount_mismatch", f.wireAmount);
      printCheck(io, "projection at the boundary", "projection_mismatch", f.projection);
    }
    io.out(result.cutoverReady ? "cutover classes: none" : "cutover classes present: not ready (spec 044 §5.3, §5.4)");
  }
  return result.cutoverReady ? SWEEP_EXIT.ok : SWEEP_EXIT.blocked;
}

/**
 * The pool of the sweep: one connection on the domain role (`DATABASE_URL`) whose transactions are
 * `REPEATABLE READ READ ONLY`, so every read of one sweep sees one snapshot (a legacy change
 * committed mid-sweep cannot pair a new price with an old change-log watermark) and nothing is
 * written. Set at connection start: `runWithTenantContext` has already queried when `work` runs.
 */
export function sweepPoolConfig(env: NodeJS.ProcessEnv): PoolConfig {
  const connectionString = env["DATABASE_URL"]?.trim();
  if (!connectionString) throw new Error("DATABASE_URL is required");
  return {
    connectionString,
    max: 1,
    options: "-c default_transaction_isolation=repeatable\\ read -c default_transaction_read_only=on",
  };
}

export const sweepFromEnv =
  (env: NodeJS.ProcessEnv, clock: () => Date = () => new Date()): SweepCliIo["run"] =>
  async (args) => {
    const pool = new Pool(sweepPoolConfig(env));
    const ctx = { tenantId: args.tenantId, isPlatformAdmin: false };
    try {
      return await runWithTenantContext(pool, ctx, async (client): Promise<SweepResult | SweepSkipped> => {
        if (args.legacyOnly === true) {
          const authority = await tenantAuthority(client, args.tenantId);
          // No row is corruption, never a tenant to skip.
          if (authority === null) throw new Error("the tenant has no pricing authority row");
          if (authority !== "legacy") return { skipped: "not_legacy", authority };
        }
        return await runEquivalenceSweep(client, args.tenantId, clock(), args.sample);
      });
    } finally {
      await pool.end();
    }
  };

/* istanbul ignore next -- process wiring only; runSweepCli and sweepFromEnv carry the logic */
if (require.main === module) {
  runSweepCli(process.argv.slice(2), { out: (line) => process.stdout.write(`${line}\n`), run: sweepFromEnv(process.env) })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      process.stderr.write(`pricing-equivalence-sweep failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
