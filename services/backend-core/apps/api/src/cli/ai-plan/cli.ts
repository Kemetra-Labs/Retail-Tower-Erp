/**
 * ai-plan (Jira RTV-62): the database-free part of the operator command that shows, grants and revokes ONE
 * shop's AI plan. `../ai-plan.ts` wires the database.
 *
 *   - A grant is a trial on `ai_preview@2` (migration 0166) with an end date, so it lapses by itself. The end
 *     date is an instant with a zone, at most 92 days ahead.
 *   - A revoke publishes state `none`, effective at once. It closes whatever plan is in force, and a grant
 *     scheduled for later, because the newest revision wins. It does not trust this machine's clock to skip
 *     the write: a plan past its end date is still revoked, because the Asks go by the database's clock.
 *   - The owner's opt-outs are a separate record: a grant never turns an opted-out feature back on.
 *   - Repeating a command that already took effect writes nothing. `--dry-run` never writes.
 *
 * The write is the RT-664 service (`AiEntitlementGrants`): platform-admin actor, reason, optimistic version and
 * one audit row. Output is one JSON line. The reason is stored in the audit record: no personal data in it.
 */
import type { CurrentRevision, RevisionInput } from "../../ai-entitlements";
import { readFlags } from "../cli-flags";

export const AI_PLAN = { planCode: "ai_preview", catalogVersion: 2 } as const;
const MAX_GRANT_DAYS = 92;
const DAY_MS = 86_400_000;

export const EXIT = { ok: 0, usage: 2, refused: 3 } as const;

const USAGE =
  "usage: ai-plan show|grant|revoke --tenant <uuid> --actor <platform admin user uuid> " +
  "[grant: --until <RFC 3339 instant with zone>] [grant, revoke: --reason <text> [--dry-run]]";

type Command = "show" | "grant" | "revoke";

interface Target {
  readonly tenantId: string;
  readonly actorUserId: string;
}

interface ParsedArgs extends Target {
  readonly command: Command;
  readonly until: string;
  readonly reason: string;
  readonly dryRun: boolean;
}

export interface AiPlanSession {
  tenant(): Promise<{ readonly name: string; readonly status: string } | null>;
  current(): Promise<CurrentRevision>;
  publish(input: RevisionInput): Promise<{ readonly entitlementVersion: number }>;
  close(): Promise<void>;
}

export interface AiPlanIo {
  readonly out: (line: string) => void;
  readonly now: () => Date;
  /** Called only after the arguments are valid. */
  readonly connect: (target: Target) => Promise<AiPlanSession>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;
const IDS = ["--tenant", "--actor"];
const FLAGS: Readonly<Record<Command, { readonly valued: readonly string[]; readonly bare: readonly string[] }>> = {
  show: { valued: IDS, bare: [] },
  grant: { valued: [...IDS, "--until", "--reason"], bare: ["--dry-run"] },
  revoke: { valued: [...IDS, "--reason"], bare: ["--dry-run"] },
};

function isCommand(value: string | undefined): value is Command {
  return value === "show" || value === "grant" || value === "revoke";
}

export function parseArgs(argv: readonly string[]): ParsedArgs | null {
  const [command, ...rest] = argv;
  if (!isCommand(command)) return null;
  const { valued, bare } = FLAGS[command];
  const flags = readFlags(rest, new Set(valued), new Set(bare));
  // Every valued flag of the command is required.
  if (flags === null || valued.some((f) => !flags.has(f))) return null;
  // A forgotten value must not swallow the next flag: `--reason --dry-run` would write for real.
  if ([...flags.values()].some((v) => v.startsWith("--"))) return null;
  const tenantId = flags.get("--tenant")!;
  const actorUserId = flags.get("--actor")!;
  const reason = (flags.get("--reason") ?? "").trim();
  if (!UUID.test(tenantId) || !UUID.test(actorUserId)) return null;
  if (command !== "show" && (reason.length < 1 || reason.length > 500)) return null;
  return {
    command,
    tenantId: tenantId.toLowerCase(),
    actorUserId: actorUserId.toLowerCase(),
    until: flags.get("--until") ?? "",
    reason,
    dryRun: flags.has("--dry-run"),
  };
}

/** The end date as a canonical instant, or null when it is malformed, not in the future or too far ahead. */
function endDate(raw: string, now: Date): string | null {
  const day = INSTANT.exec(raw)?.[1];
  const at = Date.parse(raw);
  // `Date.parse` rolls 30 February over to March: the calendar day must survive a round trip.
  if (day === undefined || Number.isNaN(at) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) return null;
  const ahead = at - now.getTime();
  return ahead > 0 && ahead <= MAX_GRANT_DAYS * DAY_MS ? new Date(at).toISOString() : null;
}

/** States that open nothing at any time. */
const CLOSED_STATES: ReadonlySet<string> = new Set(["none", "expired", "cancelled"]);

/** The revision that opens a plan now, or null. */
function planInForce(current: CurrentRevision, now: Date): NonNullable<CurrentRevision["effective"]> | null {
  const e = current.effective;
  if (e === null || !["trial", "active", "grace"].includes(e.state)) return null;
  return e.effectiveUntil === null || e.effectiveUntil.getTime() > now.getTime() ? e : null;
}

/** A newer revision exists that is not in effect yet. */
function hasScheduledChange(current: CurrentRevision): boolean {
  return current.headVersion > (current.effective?.version ?? 0);
}

type Outcome = Readonly<Record<string, unknown>> & { readonly outcome: string };
const refused = (reason: string): Outcome => ({ outcome: "refused", reason });

function show(current: CurrentRevision, now: Date): Outcome {
  const e = current.effective;
  return {
    outcome: "ok",
    inForce: planInForce(current, now) !== null,
    scheduledChange: hasScheduledChange(current),
    state: e?.state ?? "none",
    planCode: e?.planCode ?? null,
    catalogVersion: e?.catalogVersion ?? null,
    effectiveUntil: e?.effectiveUntil?.toISOString() ?? null,
    overrideCount: e?.overrideCount ?? 0,
    entitlementVersion: current.headVersion,
  };
}

async function grant(session: AiPlanSession, args: ParsedArgs, at: { current: CurrentRevision; now: Date; effectiveUntil: string }): Promise<Outcome> {
  const { current, now, effectiveUntil } = at;
  if (hasScheduledChange(current)) return refused("scheduled_change");
  const inForce = planInForce(current, now);
  if (inForce !== null && inForce.planCode !== AI_PLAN.planCode) return refused("other_plan_in_force");
  // A new revision would drop them, and turn a feature disabled for this shop back on.
  if ((current.effective?.overrideCount ?? 0) > 0) return refused("has_overrides");
  const same = inForce?.catalogVersion === AI_PLAN.catalogVersion && inForce.state === "trial";
  if (same && inForce.effectiveUntil?.toISOString() === effectiveUntil) {
    return { outcome: "already_in_force", entitlementVersion: inForce.version, ...AI_PLAN, effectiveUntil };
  }
  if (args.dryRun) return { outcome: "would_grant", ...AI_PLAN, effectiveUntil };
  const published = await session.publish({
    expectedVersion: current.headVersion,
    state: "trial",
    ...AI_PLAN,
    effectiveUntil,
    reason: args.reason,
  });
  return { outcome: "granted", ...published, ...AI_PLAN, effectiveUntil };
}

async function revoke(session: AiPlanSession, args: ParsedArgs, current: CurrentRevision): Promise<Outcome> {
  if (CLOSED_STATES.has(current.effective?.state ?? "none") && !hasScheduledChange(current)) return { outcome: "already_off" };
  if (args.dryRun) return { outcome: "would_revoke" };
  const published = await session.publish({
    expectedVersion: current.headVersion,
    state: "none",
    planCode: null,
    catalogVersion: null,
    effectiveUntil: null,
    reason: args.reason,
  });
  return { outcome: "revoked", ...published };
}

export async function runAiPlanCli(argv: readonly string[], io: AiPlanIo): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    io.out(USAGE);
    return EXIT.usage;
  }
  const finish = (result: Outcome, tenantName?: string): number => {
    io.out(JSON.stringify({ command: args.command, tenantId: args.tenantId, ...(tenantName === undefined ? {} : { tenantName }), ...result }));
    return result.outcome === "refused" ? EXIT.refused : EXIT.ok;
  };
  const now = io.now();
  const effectiveUntil = args.command === "grant" ? endDate(args.until, now) : "";
  if (effectiveUntil === null) return finish(refused("end_date"));

  const session = await io.connect({ tenantId: args.tenantId, actorUserId: args.actorUserId });
  try {
    // The actor check comes first: `current` refuses anyone who is not a platform admin.
    const current = await session.current();
    const tenant = await session.tenant();
    if (tenant === null) return finish(refused("unknown_tenant"));
    if (args.command === "show") return finish(show(current, now), tenant.name);
    if (args.command === "revoke") return finish(await revoke(session, args, current), tenant.name);
    if (tenant.status !== "active") return finish(refused("tenant_not_active"), tenant.name);
    return finish(await grant(session, args, { current, now, effectiveUntil }), tenant.name);
  } finally {
    await session.close();
  }
}
