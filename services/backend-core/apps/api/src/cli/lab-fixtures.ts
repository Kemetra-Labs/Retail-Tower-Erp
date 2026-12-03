#!/usr/bin/env node
/**
 * lab-fixtures — RT-1309 (S1 of the RT-1308 design).
 *
 * Lab-only CLI that provisions synthetic POS cashiers for load tests: a
 * Descope Test User plus the Backend-Core user, active identity link and
 * `store_staff` membership the cashier admission requires. It adds no HTTP
 * route and changes no admission, sale, posting, invitation or sign-in code.
 * This file is the CLI's provider factory (RT-796 fence allow-list); the rest
 * of `cli/lab-fixtures/` is provider-neutral except the Descope adapter.
 *
 *   node dist/cli/lab-fixtures.js status    --tenant <uuid> --store <uuid> --count <n>
 *   node dist/cli/lab-fixtures.js provision --tenant <uuid> --store <uuid> --count <n> [--dry-run]
 *   node dist/cli/lab-fixtures.js ai-grant  --tenant <uuid> --store <uuid> --actor <uuid> --days <1-30> [--dry-run]
 *     (RT-1641: a trial AI entitlement on `ai_preview@1` for the synthetic tenant; needs only
 *      RT_LAB_FIXTURES, DATABASE_URL and DESCOPE_PROJECT_ID; see lab-fixtures/ai-grant.ts)
 *
 * Environment: RT_LAB_FIXTURES=enabled (passed per invocation, e.g.
 * `docker exec -e RT_LAB_FIXTURES=enabled`; never set in compose), DATABASE_URL
 * (domain role), AUTH_LOOKUP_DATABASE_URL (required when NODE_ENV=production),
 * DESCOPE_PROJECT_ID, DESCOPE_MANAGEMENT_KEY. Guards: see lab-fixtures/guards.ts.
 * Exit codes: 0 ok · 2 usage · 3 guard refused · 4 a fixture refused · 5 stopped (provider unavailable).
 */
import { Pool } from "pg";

import { runWithTenantContext } from "@data-pulse-2/db";

import { platformEntitlementGrants } from "../ai-entitlements";
import { configuredDescopeIssuer, DESCOPE_PROVIDER_KEY } from "../pos-operators/descope-verifier";
import { AI_GRANT_PLAN, AI_GRANT_REASON, type AiGrantDeps, type AiGrantIo } from "./lab-fixtures/ai-grant";
import { runCli, type CliIo } from "./lab-fixtures/cli";
import { assertDatabaseGuards } from "./lab-fixtures/guards";
import { DescopeTestUsers } from "./lab-fixtures/descope-test-users";
import { PgFixtureStore } from "./lab-fixtures/fixture-store";

/** A required setting; `name` is only used in the error message. */
function required(value: string | undefined, name: string): string {
  const v = (value ?? "").trim();
  if (v === "") throw new Error(`${name} is required`);
  return v;
}

function lookupUrl(env: NodeJS.ProcessEnv): string {
  const url = (env["AUTH_LOOKUP_DATABASE_URL"] ?? "").trim();
  if (url !== "") return url;
  if (env["NODE_ENV"] === "production") throw new Error("AUTH_LOOKUP_DATABASE_URL is required in production");
  return required(env["DATABASE_URL"], "DATABASE_URL");
}

/** The identity-provider project the environment names (empty when unset). */
export function providerProjectIdFrom(env: NodeJS.ProcessEnv): string {
  return (env["DESCOPE_PROJECT_ID"] ?? "").trim();
}

export const connectFromEnv =
  (env: NodeJS.ProcessEnv): CliIo["connect"] =>
  async (args) => {
    const projectId = required(env["DESCOPE_PROJECT_ID"], "DESCOPE_PROJECT_ID");
    const issuer = configuredDescopeIssuer(projectId);
    const domainUrl = required(env["DATABASE_URL"], "DATABASE_URL");
    const lookupConnection = lookupUrl(env);
    const managementKey = required(env["DESCOPE_MANAGEMENT_KEY"], "DESCOPE_MANAGEMENT_KEY");
    const domain = new Pool({ connectionString: domainUrl, max: 2 });
    const lookup = new Pool({ connectionString: lookupConnection, max: 1 });
    const provider = new DescopeTestUsers({ projectId, managementKey, fetch: (input, init) => fetch(input, init) });
    const store = new PgFixtureStore({
      domain,
      lookup,
      tenantId: args.tenantId,
      storeId: args.storeId,
      providerKey: DESCOPE_PROVIDER_KEY,
      issuer,
    });
    return {
      deps: { provider, store, providerKey: DESCOPE_PROVIDER_KEY, issuer },
      close: async () => {
        await Promise.allSettled([domain.end(), lookup.end()]);
      },
    };
  };

/**
 * RT-1641: the `ai-grant` dependencies. One domain pool (no identity provider): the database
 * guards run in the tenant's RLS context, and the write is the RT-664 platform revision service.
 */
export const connectAiGrantFromEnv =
  (env: NodeJS.ProcessEnv): AiGrantIo["connect"] =>
  async (args) => {
    const domain = new Pool({ connectionString: required(env["DATABASE_URL"], "DATABASE_URL"), max: 2 });
    const grants = platformEntitlementGrants(domain);
    const actor = { actorUserId: args.actorUserId, requestId: null };
    const deps: AiGrantDeps = {
      assertGuards: () =>
        runWithTenantContext(domain, { tenantId: args.tenantId, isPlatformAdmin: false }, (client) =>
          assertDatabaseGuards(client, args.tenantId, args.storeId),
        ),
      current: () => grants.currentRevision(actor, args.tenantId),
      publish: ({ expectedVersion, effectiveUntil }) =>
        grants.publishRevision(actor, args.tenantId, {
          expectedVersion,
          state: "trial",
          planCode: AI_GRANT_PLAN.planCode,
          catalogVersion: AI_GRANT_PLAN.catalogVersion,
          effectiveUntil,
          reason: AI_GRANT_REASON,
        }),
      now: () => new Date(),
    };
    return { deps, close: () => domain.end() };
  };

/* istanbul ignore next -- process wiring only; runCli and connectFromEnv carry the logic */
if (require.main === module) {
  runCli(process.argv.slice(2), {
    env: process.env,
    out: (line) => process.stdout.write(`${line}\n`),
    providerProjectId: providerProjectIdFrom(process.env),
    connect: connectFromEnv(process.env),
    connectAiGrant: connectAiGrantFromEnv(process.env),
  })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      // Messages here are ours (no key or token is ever placed in one).
      process.stderr.write(`lab-fixtures failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
