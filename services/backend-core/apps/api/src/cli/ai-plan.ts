#!/usr/bin/env node
/**
 * ai-plan (Jira RTV-62). Operator CLI: show, grant (with an end date) or revoke ONE shop's AI plan, through the
 * RT-664 platform revision service. It adds no HTTP route. Runbook: docs/operations/ai-switch-on.md.
 *
 *   node dist/cli/ai-plan.js show   --tenant <uuid> --actor <uuid>
 *   node dist/cli/ai-plan.js grant  --tenant <uuid> --actor <uuid> --until 2027-01-31T21:00:00Z --reason "<why>" [--dry-run]
 *   node dist/cli/ai-plan.js revoke --tenant <uuid> --actor <uuid> --reason "<why>" [--dry-run]
 *
 * `--actor` is the platform admin the audit row names. The command checks that the user is one; it cannot check
 * who is typing, so access to it is access to the API container.
 * Granting a shop is the owner's decision each time. The grant opens nothing while AI_GATEWAY_ENABLED is off.
 *
 * Environment: DATABASE_URL (the domain role). Exit codes: 0 ok · 1 failed · 2 usage · 3 refused.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import { platformEntitlementGrants } from "../ai-entitlements";
import { tenantNameAndStatus } from "../tenants";
import { runAiPlanCli, type AiPlanIo } from "./ai-plan/cli";

export const connectFromEnv =
  (env: NodeJS.ProcessEnv): AiPlanIo["connect"] =>
  async ({ tenantId, actorUserId }) => {
    const url = (env["DATABASE_URL"] ?? "").trim();
    if (url === "") throw new Error("DATABASE_URL is required");
    const pool = new Pool({ connectionString: url, max: 1 });
    const grants = platformEntitlementGrants(pool);
    const actor = { actorUserId, requestId: null };
    return {
      tenant: () => runWithTenantContext(pool, { tenantId, isPlatformAdmin: false }, (client) => tenantNameAndStatus(client, tenantId)),
      current: () => grants.currentRevision(actor, tenantId),
      publish: (input) => grants.publishRevision(actor, tenantId, input),
      close: () => pool.end(),
    };
  };

/* istanbul ignore next -- process wiring only; runAiPlanCli and connectFromEnv carry the logic */
if (require.main === module) {
  runAiPlanCli(process.argv.slice(2), {
    out: (line) => process.stdout.write(`${line}\n`),
    now: () => new Date(),
    connect: connectFromEnv(process.env),
  })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      // Messages here are ours or the driver's; no credential is ever placed in one.
      process.stderr.write(`ai-plan failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
