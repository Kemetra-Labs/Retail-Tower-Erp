#!/usr/bin/env node
/**
 * erp-restore-reoffer (Jira RTV-128). Operator CLI for ONE company, after ERPNext was restored from a backup: list the
 * sales and returns posted since that backup, then offer them to the Connector again. Before that, `items` lists the
 * linked Items the restored ERPNext does not have, and with `--ask` asks the Connector to make those Retail Tower made
 * (RTV-149). It adds no HTTP route.
 * Runbook: docs/operations/shop-backup-restore.md.
 *
 *   node dist/cli/erp-restore-reoffer.js list  --tenant <uuid> --since 2027-01-10T07:00:00+02:00 [--erp-log -] [--json]
 *   node dist/cli/erp-restore-reoffer.js apply --tenant <uuid> --since 2027-01-10T07:00:00+02:00 --actor <uuid> \
 *     --expect <count from list> --reason "<why>" [--others-done]
 *   node dist/cli/erp-restore-reoffer.js items --tenant <uuid> --erp-items - [--ask --actor <uuid>] [--json]
 *
 * `list` changes nothing. `apply` is one transaction, audited per posting under `--actor`; it cannot check who is typing,
 * so access to it is access to the API container.
 *
 * Environment: DATABASE_URL (the domain role). Exit codes: 0 ok · 1 failed · 2 usage · 3 refused.
 */
import { readFileSync } from "node:fs";

import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import { missingItemsAfterErpRestore, reofferAfterErpRestore } from "../erp-sync";
import { runRestoreReofferCli, type RestoreReofferIo } from "./erp-restore-reoffer/cli";

export function connectFromEnv(env: NodeJS.ProcessEnv): RestoreReofferIo["connect"] {
  return async (tenantId) => {
    const connectionString = env["DATABASE_URL"]?.trim();
    if (!connectionString) throw new Error("DATABASE_URL is required");
    const pool = new Pool({ connectionString, max: 1 });
    return {
      run: (input) =>
        runWithTenantContext(pool, { tenantId, isPlatformAdmin: false }, (client) => reofferAfterErpRestore(client, { tenantId, ...input })),
      items: (input) =>
        runWithTenantContext(pool, { tenantId, isPlatformAdmin: false }, (client) =>
          missingItemsAfterErpRestore(client, { tenantId, ...input }),
        ),
      close: () => pool.end(),
    };
  };
}

/* istanbul ignore next -- process wiring only; runRestoreReofferCli and connectFromEnv carry the logic */
if (require.main === module) {
  runRestoreReofferCli(process.argv.slice(2), {
    out: (line) => process.stdout.write(`${line}\n`),
    now: () => new Date(),
    readLog: (path) => readFileSync(path === "-" ? 0 : path, "utf8"),
    connect: connectFromEnv(process.env),
  })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      // Messages here are ours or the driver's; no credential is ever placed in one.
      process.stderr.write(`erp-restore-reoffer failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
