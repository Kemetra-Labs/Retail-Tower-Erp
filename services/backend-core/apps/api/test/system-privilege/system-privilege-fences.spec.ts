/**
 * RT-1389 — source fences for the rules the database cannot enforce on its own:
 *   - `app.system_privilege` is SET by exactly one source file
 *     (`packages/db/src/middleware/system-privilege.ts`), which never makes the session a
 *     platform admin and never sets `app.is_provisioner`;
 *   - each privilege value is used by exactly its one path (signup, provisioner lookup, sweep);
 *   - those three paths never set the platform-admin flag again;
 *   - (RT-1457) the request bootstrap reads of the five BOOTSTRAP files run on `membership_bootstrap`, set
 *     only through that single setter; the two guards never name the platform-admin flag at all;
 *   - RATCHET: every other production site that sets the platform-admin flag is on an explicit
 *     allowlist. A new site fails here unless this list changes in the same PR; a removed one
 *     fails until it is taken off the list (so the list only shrinks on purpose). The list is
 *     not empty: platform admin is NOT yet used only for human sessions (RT-1389 risk note).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(__dirname, "..", "..", "..", "..");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "test" || name === "__tests__") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (p.endsWith(".ts") && !p.endsWith(".d.ts") && !p.endsWith(".spec.ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

const files = [...sources(join(ROOT, "apps", "api", "src")), ...sources(join(ROOT, "apps", "worker", "src")), ...sources(join(ROOT, "packages", "db", "src"))];
const rel = (p: string): string => relative(ROOT, p).split("\\").join("/");
const read = (p: string): string => readFileSync(join(ROOT, p), "utf8");
const naming = (needle: RegExp): string[] => files.filter((f) => needle.test(readFileSync(f, "utf8"))).map(rel).sort();

const SETTER = "packages/db/src/middleware/system-privilege.ts";
const PATHS = {
  signup: "apps/api/src/signups/signups.service.ts",
  provisioner_lookup: "apps/api/src/erp-provisioning/provisioner-auth.guard.ts",
  provisioning_sweep: "packages/db/src/helpers/erp-provisioning-sweep.ts",
  // RT-1485 (0123 residual 2, RT-1151 c17827): the legacy price import CLI is its one call site.
  pricing_legacy_import: "apps/api/src/cli/pricing-legacy-import.ts",
} as const;

/** RT-1457: the request bootstrap callers of the shared `membership_bootstrap` privilege (migration 0120). */
const BOOTSTRAP_FILES = [
  "apps/api/src/auth/roles.guard.ts",
  "apps/api/src/auth/signin-memberships.ts",
  "apps/api/src/context/context.service.ts",
  "apps/api/src/context/tenant-context.guard.ts",
  "apps/api/src/pos-shifts/pos-shifts.service.ts",
] as const;
/** The two guards that run on every authenticated request. */
const REQUEST_GUARDS = ["apps/api/src/auth/roles.guard.ts", "apps/api/src/context/tenant-context.guard.ts"] as const;

/** Source without comments, so a doc comment cannot hide or fake a code use. */
const code = (p: string): string => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

const PLATFORM_ADMIN = /isPlatformAdmin:\s*true|set_config\(\s*'app\.is_platform_admin',\s*'true'/;

/** The production sites that still set the platform-admin flag (RT-1389 ratchet; shrink only). */
const PLATFORM_ADMIN_ALLOWLIST = [
  "apps/api/src/ai-entitlements/entitlement-grants.ts",
  "apps/api/src/audit/audit.repository.ts",
  "apps/api/src/audit/outbox-audit-enqueuer.ts",
  "apps/api/src/device-health/version-policy.service.ts",
  "apps/api/src/erp-provisioning/provisioner-credential.service.ts",
  "apps/api/src/erp-provisioning/provisioning-feed.service.ts",
  // RTV-147: only `approveCreation`, the platform admin's own route (PlatformAdminGuard), for the one tenant it names.
  "apps/api/src/erp-sync/erpnext-item-setup/item-setup-console.service.ts",
  "apps/api/src/memberships/invitations.service.ts",
  "apps/api/src/outbox/admin.controller.ts",
  "apps/api/src/outbox/admin.module.ts",
  "apps/api/src/platform-support-sessions/support-session.lifecycle.ts",
  "apps/api/src/pos-pilot-releases/pilot-release-registry.service.ts",
  "apps/api/src/pos-pilot-releases/pilot-tenants.service.ts",
  "apps/api/src/tenant-access-entitlement/access-entitlement.service.ts",
  "apps/api/src/tenants/tenants.service.ts",
  "apps/worker/src/audit/drizzle-audit-retention.repository.ts",
  "apps/worker/src/erp-sync/erpnext-reconciliation/stock-run-sweep.repository.ts",
  "apps/worker/src/observability/metrics/worker.metrics.ts",
  "apps/worker/src/outbox/drainer.processor.ts",
  "apps/worker/src/outbox/drizzle-outbox-retention.repository.ts",
  "apps/worker/src/outbox/retention.processor.ts",
  "apps/worker/src/sales/sale-redrive.repository.ts",
  "apps/worker/src/worker.module.ts",
  // RT-1503: the shared tenant listing of the per-tenant sweeps; RTV-21 moved it from the worker's
  // tenants port here because the API's pricing startup guard needs it too. TENANT_LISTING_FILES
  // below keeps it as narrow as it was in the worker.
  "packages/db/src/helpers/all-tenant-ids.ts",
  "packages/db/src/middleware/tenant-context.ts",
  "packages/db/src/outbox/producer.ts",
  "packages/db/src/outbox/repository.ts",
];

/** RTV-21: the only files whose code may name `listAllTenantIds` (a platform-admin read of every tenant id). */
const TENANT_LISTING_FILES = [
  "apps/worker/src/ai-usage/reservation-sweep.repository.ts",
  "apps/worker/src/catalog/catalog-import/import-retention.repository.ts",
  "apps/worker/src/platform-support-sessions/support-notice.repository.ts",
  "apps/worker/src/morning-briefing/morning-briefing.repository.ts",
  "apps/worker/src/pos-cashier-admissions/replay-purge.repository.ts",
  "apps/worker/src/sync-failure-alert/sync-failure-alert.repository.ts",
  "apps/worker/src/tenants/index.ts",
  "packages/db/src/helpers/all-tenant-ids.ts",
  "packages/db/src/helpers/pricing-startup-guard.ts",
  "packages/db/src/index.ts",
];

/**
 * RTV-58: the only files whose code may name the door that opens a tenant as platform admin for a checked staff
 * member, or its wrapper in `memberships`. The ratchet above sees only the file that holds the door.
 */
const STAFF_TENANT_DOOR_FILES = [
  "apps/api/src/memberships/first-owner-invitation.service.ts",
  "apps/api/src/memberships/owner-invitation.ts",
  "apps/api/src/memberships/owner-recovery.service.ts",
  "apps/api/src/platform-support-sessions/index.ts",
  "apps/api/src/platform-support-sessions/support-session.lifecycle.ts",
];

describe("system privilege fences (RT-1389)", () => {
  it("only system-privilege.ts SETS app.system_privilege, and it never makes the session a platform admin or a provisioner", () => {
    expect(naming(/set_config\(\s*'app\.system_privilege'/)).toEqual([SETTER]);
    const src = read(SETTER);
    expect(src).not.toMatch(PLATFORM_ADMIN);
    expect(src).toMatch(/isPlatformAdmin:\s*false/);
    expect(src).not.toMatch(/set_config\(\s*'app\.is_provisioner'/);
  });

  it.each(Object.entries(PATHS))("the %s privilege is used by %s only", (privilege, file) => {
    expect(naming(new RegExp(`privilege:\\s*"${privilege}"`))).toEqual([file]);
  });

  it.each(Object.values(PATHS))("%s never sets the platform-admin flag", (file) => {
    const src = read(file);
    expect(src).not.toMatch(PLATFORM_ADMIN);
    expect(src).not.toMatch(/PLATFORM_CTX/);
    expect(src).toMatch(/runWithSystemPrivilege/);
  });

  it("every other production platform-admin site is on the allowlist, and the allowlist names no site that is gone", () => {
    expect(naming(PLATFORM_ADMIN)).toEqual([...PLATFORM_ADMIN_ALLOWLIST].sort());
  });

  it("membership_bootstrap is used by exactly the five request-bootstrap files, and only through the single setter (RT-1457)", () => {
    // Code only (comments stripped): a doc comment alone cannot satisfy or fake the fence.
    const usedInCode = files
      .map(rel)
      .filter((f) => /privilege:\s*"membership_bootstrap"/.test(code(f)))
      .sort();
    expect(usedInCode).toEqual([...BOOTSTRAP_FILES].sort());
    expect(naming(/set_config\(\s*'app\.system_privilege'/)).toEqual([SETTER]);
  });

  it.each(BOOTSTRAP_FILES)("%s never sets the platform-admin flag and reads through runWithSystemPrivilege (RT-1457)", (file) => {
    expect(read(file)).not.toMatch(PLATFORM_ADMIN);
    expect(code(file)).toMatch(/runWithSystemPrivilege\(/); // a call, not only the import
  });

  it.each(REQUEST_GUARDS)("%s never sets isPlatformAdmin: true or names app.is_platform_admin in code (RT-1457)", (file) => {
    const src = code(file);
    expect(src).not.toMatch(/isPlatformAdmin:\s*true/);
    expect(src).not.toMatch(/app\.is_platform_admin/);
    expect(src).not.toMatch(/runWithTenantContext\(/);
  });

  it("the allowlist no longer carries any of the five bootstrap files and has shrunk to 26 (RT-1457, RT-1551; it only shrinks)", () => {
    // RT-1551: the AI usage reservation sweep lists tenants through the shared tenants port.
    expect(PLATFORM_ADMIN_ALLOWLIST).toHaveLength(26);
    for (const file of BOOTSTRAP_FILES) expect(PLATFORM_ADMIN_ALLOWLIST).not.toContain(file);
  });

  it("only the listed files name the all-tenants listing in code (RTV-21)", () => {
    const users = files.map(rel).filter((f) => /\blistAllTenantIds\b/.test(code(f))).sort();
    expect(users).toEqual([...TENANT_LISTING_FILES].sort());
  });

  it("only the listed files name the staff door into a tenant in code (RTV-58)", () => {
    const users = files.map(rel).filter((f) => /\b(withStaffTenantCtx|inTenantAsStaff)\b/.test(code(f))).sort();
    expect(users).toEqual([...STAFF_TENANT_DOOR_FILES].sort());
  });

  it("no privilege path uses the provisioner context", () => {
    for (const file of [SETTER, ...Object.values(PATHS)]) expect(read(file)).not.toMatch(/runAsProvisioner\(|set_config\([^)]*is_provisioner/);
  });
});
