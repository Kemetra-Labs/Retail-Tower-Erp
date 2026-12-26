#!/usr/bin/env node
/**
 * pricing-cutover — Jira RTV-21 (spec 044 §6.3 cutover, §8.2 R1 rollback). Operator CLI for ONE tenant.
 * No HTTP route and no scheduled job. Nothing runs it on a real tenant without the owner's approval.
 *
 * Environment: DATABASE_URL, the MIGRATION OWNER (it must be a member of `pricing_projection_writer`;
 * the API's runtime role can neither change the authority row nor run the reverse projection).
 * PRICING_REHEARSAL_TENANT_ID names the one tenant a `rehearsal` evidence file is accepted for.
 * Exit codes: 0 done or dry run · 1 failed · 2 usage · 3 refused · 4 COMMIT outcome unknown.
 * Runbook: docs/operations/pricing-cutover.md.
 */
import { readFileSync } from "node:fs";

import { newId } from "@data-pulse-2/shared";
import { Pool } from "pg";

import { abortCutover, cutoverStatus, runCutover, runRollback, type PricingRunner } from "../pricing";
import { parseEvidence, runCutoverCli, type CutoverCliIo } from "./pricing-cutover/cli";
import { runAsPricingImporter } from "./pricing-importer-runner";

async function withRunner<T>(env: NodeJS.ProcessEnv, tenantId: string, work: (runner: PricingRunner) => Promise<T>): Promise<T> {
  const url = (env["DATABASE_URL"] ?? "").trim();
  if (url === "") throw new Error("DATABASE_URL is required (the migration owner)");
  const pool = new Pool({ connectionString: url, max: 1, application_name: "pricing-cutover" });
  // An idle connection that drops emits `error` on the pool; the next query reports it.
  pool.on("error", () => undefined);
  try {
    return await work((fn) => runAsPricingImporter(pool, tenantId, fn));
  } finally {
    await pool.end();
  }
}

export function ioFromEnv(env: NodeJS.ProcessEnv, out: CutoverCliIo["out"]): CutoverCliIo {
  return {
    out,
    status: (args) => withRunner(env, args.tenantId, (runner) => runner((client) => cutoverStatus(client, args.tenantId))),
    run: (args) =>
      withRunner(env, args.tenantId, (runner) => {
        const actor = { tenantId: args.tenantId, actorUserId: args.actorUserId, correlationId: newId() };
        if (args.command === "abort") return abortCutover(runner, actor);
        if (args.command === "rollback") {
          const { dryRun, unpricedOnError, acceptOpenEnded, maxSeconds } = args;
          return runRollback(runner, { actor, dryRun, unpricedOnError, acceptOpenEnded, maxSeconds });
        }
        const evidence = parseEvidence(readFileSync(args.evidenceFile, "utf8"));
        if (evidence === null) throw new Error(`${args.evidenceFile} is not an evidence file (see the runbook)`);
        return runCutover(runner, {
          actor,
          evidence,
          rehearsalTenantId: env["PRICING_REHEARSAL_TENANT_ID"]?.trim().toLowerCase() || null,
          runtimeRoles: args.runtimeRoles,
          allowIdleRoles: args.allowIdleRoles,
          dryRun: args.dryRun,
          twoPhase: args.twoPhase,
          resume: args.command === "resume",
          maxSeconds: args.maxSeconds,
        });
      }),
  };
}

/* istanbul ignore next -- process wiring only; runCutoverCli and ioFromEnv carry the logic */
if (require.main === module) {
  runCutoverCli(process.argv.slice(2), ioFromEnv(process.env, (line) => process.stdout.write(`${line}\n`)))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      // Messages here are ours or the driver's; no credential is ever placed in one.
      process.stderr.write(`pricing-cutover failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
