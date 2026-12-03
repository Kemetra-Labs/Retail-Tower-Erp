/**
 * `lab-fixtures ai-grant` — RT-1641 (W8 lab enablement for the RT-1638 verification).
 *
 * Publishes ONE trial AI entitlement revision on the preview catalogue version `ai_preview@1`
 * (migration 0149) for an allow-listed synthetic lab tenant, so the Manager Sales Ask/Explain
 * route (RT-1539) can be exercised in the lab on synthetic data. Nothing else:
 *   - the same lab guards as `provision`, all before any write: the `RT_LAB_FIXTURES` flag, the
 *     lab identity project, the code allowlist of synthetic tenants, then the database's own name
 *     (`rtlab`), an unprivileged role and the tenant's "(synthetic)" name and live store;
 *   - the write is the RT-664 platform service (`AiEntitlementGrants.publishRevision`): the actor
 *     must be a platform admin, the row is written in the tenant's RLS context with the platform
 *     flag, the catalogue is checked, the chain is optimistic (`expectedVersion`), and an audit
 *     row is written. This file adds no SQL of its own;
 *   - a trial always ends (`--days`, 1–30): the grant lapses by itself;
 *   - a trial on `ai_preview@1` already in force for at least another day is left as it is.
 *
 *   node dist/cli/lab-fixtures.js ai-grant --tenant <uuid> --store <uuid> --actor <uuid> --days <1-30> [--dry-run]
 *
 * Output is JSON lines with ids, versions and instants only.
 */
import { assertStaticGuards, GuardRefusedError } from "./guards";

export const AI_GRANT_PLAN = { planCode: "ai_preview", catalogVersion: 1 } as const;
export const AI_GRANT_MAX_DAYS = 30;
export const AI_GRANT_REASON = "RT-1641 lab-only trial on a synthetic tenant for the RT-1638 Manager Sales verification";
const DAY_MS = 86_400_000;

export interface AiGrantArgs {
  readonly tenantId: string;
  readonly storeId: string;
  readonly actorUserId: string;
  readonly days: number;
  readonly dryRun: boolean;
}

export interface EffectiveGrant {
  readonly version: number;
  readonly state: string;
  readonly planCode: string | null;
  readonly catalogVersion: number | null;
  readonly effectiveUntil: Date | null;
}

/** The seam `runAiGrant` depends on (faked in unit tests). */
export interface AiGrantDeps {
  /** The database guards (lab database, unprivileged role, synthetic tenant and its store). */
  assertGuards(): Promise<void>;
  current(): Promise<{ headVersion: number; effective: EffectiveGrant | null }>;
  publish(input: { expectedVersion: number; effectiveUntil: string }): Promise<{ entitlementVersion: number }>;
  now(): Date;
}

export interface AiGrantIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly out: (line: string) => void;
  readonly providerProjectId: string;
  readonly connect: (args: AiGrantArgs) => Promise<{ deps: AiGrantDeps; close: () => Promise<void> }>;
}

export const AI_GRANT_EXIT = { ok: 0, usage: 2, guard: 3 } as const;

const USAGE = "usage: lab-fixtures ai-grant --tenant <uuid> --store <uuid> --actor <uuid> --days <1-30> [--dry-run]";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FLAGS = ["--tenant", "--store", "--actor", "--days"] as const;

function readFlags(rest: readonly string[]): { flags: Map<string, string>; dryRun: boolean } | null {
  const flags = new Map<string, string>();
  let dryRun = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--dry-run" && !dryRun) {
      dryRun = true;
      continue;
    }
    const value = rest[i + 1];
    const known = (FLAGS as readonly string[]).includes(flag ?? "");
    if (!known || value === undefined || flags.has(flag!)) return null;
    flags.set(flag!, value);
    i++;
  }
  return { flags, dryRun };
}

/** `argv` without the `ai-grant` command word. */
export function parseAiGrantArgs(rest: readonly string[]): AiGrantArgs | null {
  const read = readFlags(rest);
  if (read === null || read.flags.size !== FLAGS.length) return null;
  const { flags, dryRun } = read;
  return {
    tenantId: flags.get("--tenant")!,
    storeId: flags.get("--store")!,
    actorUserId: flags.get("--actor")!,
    days: Number(flags.get("--days")),
    dryRun,
  };
}

function assertAiGrantInput(args: AiGrantArgs): void {
  if (!UUID_RE.test(args.actorUserId)) throw new GuardRefusedError("input", "actor must be a lowercase UUID");
  if (!Number.isInteger(args.days) || args.days < 1 || args.days > AI_GRANT_MAX_DAYS) {
    throw new GuardRefusedError("input", `days must be an integer from 1 to ${AI_GRANT_MAX_DAYS}`);
  }
}

/** A trial on the preview plan that stays in force for at least another day needs no new revision. */
export function grantInForce(effective: EffectiveGrant | null, now: Date): boolean {
  if (effective === null || effective.planCode !== AI_GRANT_PLAN.planCode) return false;
  if (effective.catalogVersion !== AI_GRANT_PLAN.catalogVersion || effective.state !== "trial") return false;
  return effective.effectiveUntil !== null && effective.effectiveUntil.getTime() - now.getTime() >= DAY_MS;
}

function untilFrom(now: Date, days: number): string {
  return new Date(now.getTime() + days * DAY_MS).toISOString();
}

export async function runAiGrant(rest: readonly string[], io: AiGrantIo): Promise<number> {
  const args = parseAiGrantArgs(rest);
  if (args === null) {
    io.out(JSON.stringify({ event: "usage", message: USAGE }));
    return AI_GRANT_EXIT.usage;
  }
  try {
    assertStaticGuards({
      env: io.env,
      providerProjectId: io.providerProjectId,
      tenantId: args.tenantId,
      storeId: args.storeId,
      count: 1,
    });
    assertAiGrantInput(args);
    if (args.dryRun) {
      io.out(JSON.stringify({ event: "ai_grant", outcome: "dry_run", tenantId: args.tenantId, ...AI_GRANT_PLAN, state: "trial", days: args.days }));
      return AI_GRANT_EXIT.ok;
    }
    const { deps, close } = await io.connect(args);
    try {
      return await grant(io, args, deps);
    } finally {
      await close();
    }
  } catch (err: unknown) {
    if (err instanceof GuardRefusedError) {
      io.out(JSON.stringify({ event: "guard_refused", family: err.family, reason: err.reason }));
      return AI_GRANT_EXIT.guard;
    }
    throw err;
  }
}

async function grant(io: AiGrantIo, args: AiGrantArgs, deps: AiGrantDeps): Promise<number> {
  await deps.assertGuards();
  const now = deps.now();
  const current = await deps.current();
  if (grantInForce(current.effective, now)) {
    io.out(
      JSON.stringify({
        event: "ai_grant",
        outcome: "already_in_force",
        tenantId: args.tenantId,
        entitlementVersion: current.effective!.version,
        effectiveUntil: current.effective!.effectiveUntil!.toISOString(),
      }),
    );
    return AI_GRANT_EXIT.ok;
  }
  const effectiveUntil = untilFrom(now, args.days);
  const published = await deps.publish({ expectedVersion: current.headVersion, effectiveUntil });
  io.out(
    JSON.stringify({
      event: "ai_grant",
      outcome: "granted",
      tenantId: args.tenantId,
      ...AI_GRANT_PLAN,
      state: "trial",
      entitlementVersion: published.entitlementVersion,
      effectiveUntil,
    }),
  );
  return AI_GRANT_EXIT.ok;
}
