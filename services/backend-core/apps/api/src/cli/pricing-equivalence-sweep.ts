#!/usr/bin/env node
/**
 * pricing-equivalence-sweep — Jira RT-1485 (spec 044 PR-11 core, PR-V1 evidence). Read-only operator
 * CLI: the §5 legacy-versus-Pricing equivalence sweep of ONE imported tenant, at the current instant.
 * It prints counts by §5.3 class, the wire-amount check, the pass at the next future event
 * boundary when one exists, whether the cutover classes are empty, and the first pairs of each
 * non-equal class (ids and statuses only, no price, no name; §XIV). It writes nothing, serves nothing
 * and switches nothing; the shadow on read-down, the nightly job and the metric are PR-11's runtime
 * half.
 *
 *   node dist/cli/pricing-equivalence-sweep.js run --tenant <uuid> [--sample <1..200>] [--json]
 *
 * Environment: DATABASE_URL (the domain role). One REPEATABLE READ, READ ONLY transaction under the
 * tenant pin (RLS); no system privilege. Exit codes: 0 no cutover-blocking class · 1 failed · 2 usage · 3 refused (not
 * imported) · 4 cutover-blocking pairs found.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool, type PoolConfig } from "pg";

import { runEquivalenceSweep, type SweepResult } from "../pricing";

export const SWEEP_EXIT = { ok: 0, usage: 2, refused: 3, blocked: 4 } as const;
export const SWEEP_USAGE = "usage: pricing-equivalence-sweep run --tenant <uuid> [--sample <1..200>] [--json]";

export interface SweepArgs {
  readonly tenantId: string;
  readonly sample: number;
  readonly json: boolean;
}

export interface SweepCliIo {
  readonly out: (line: string) => void;
  readonly run: (args: SweepArgs) => Promise<SweepResult>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSweepArgs(argv: readonly string[]): SweepArgs | null {
  const [command, ...rest] = argv;
  if (command !== "run") return null;
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    if (flags.has(flag)) return null;
    if (flag === "--json") flags.set(flag, "");
    else if ((flag === "--tenant" || flag === "--sample") && rest[i + 1] !== undefined) flags.set(flag, rest[++i]!);
    else return null;
  }
  const tenantId = flags.get("--tenant") ?? "";
  const sampleText = flags.get("--sample") ?? "20";
  const sample = /^\d{1,3}$/.test(sampleText) ? Number(sampleText) : 0;
  if (!UUID.test(tenantId) || sample < 1 || sample > 200) return null;
  return { tenantId: tenantId.toLowerCase(), sample, json: flags.has("--json") };
}

type WireAmount = Extract<SweepResult, { tenantId: string }>["wireAmount"];

/** The wire-amount lines of one pass, under its label. */
function printWireAmount(io: SweepCliIo, label: string, wire: WireAmount): void {
  io.out(`${label}: ${wire.checked} priced pairs checked, ${wire.mismatches} mismatches`);
  for (const s of wire.samples) io.out(`  wire_amount_mismatch: store ${s.store} product ${s.productId} (legacy ${s.legacy}, pricing ${s.pricing})`);
}

export async function runSweepCli(argv: readonly string[], io: SweepCliIo): Promise<number> {
  const args = parseSweepArgs(argv);
  if (args === null) {
    io.out(SWEEP_USAGE);
    return SWEEP_EXIT.usage;
  }
  const result = await io.run(args);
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
    printWireAmount(io, "wire amount", result.wireAmount);
    if (result.futureBoundary !== null) {
      const f = result.futureBoundary;
      const fc = f.counts;
      io.out(`next future event boundary ${f.at}: equal ${fc.equal} · reason_only ${fc.reason_only} · import_lag ${fc.import_lag} · blocked_exception ${fc.blocked_exception} · unexplained ${fc.unexplained}`);
      for (const s of f.samples) io.out(`  ${s.cls}: store ${s.store} product ${s.productId} (legacy ${s.legacy}, pricing ${s.pricing})`);
      printWireAmount(io, "wire amount at the boundary", f.wireAmount);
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
      return await runWithTenantContext(pool, ctx, (client) => runEquivalenceSweep(client, args.tenantId, clock(), args.sample));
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
