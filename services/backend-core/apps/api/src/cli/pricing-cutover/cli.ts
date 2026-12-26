/**
 * pricing-cutover — Jira RTV-21 (spec 044 §6.3, §8.2). The provider-free part of the operator CLI:
 * argument parsing and the report. `../pricing-cutover.ts` wires the database. The report lists ids,
 * classes and counts only (no price, no name; §XIV).
 */
import type { CutoverEvidence, CutoverOutcome, CutoverStatus } from "../../pricing";
import { readFlags } from "../cli-flags";

export const EXIT = { ok: 0, failed: 1, usage: 2, refused: 3, unknown: 4 } as const;

export const USAGE = [
  "usage: pricing-cutover status --tenant <uuid>",
  "       pricing-cutover cutover --tenant <uuid> --actor <user uuid> --evidence <file> --runtime-roles <role,role>",
  "                               [--dry-run] [--two-phase] [--allow-idle-roles] [--max-seconds <60..3600>]",
  "       pricing-cutover resume  --tenant <uuid> --actor <user uuid> --evidence <file> --runtime-roles <role,role>",
  "                               [--allow-idle-roles] [--max-seconds <60..3600>]",
  "       pricing-cutover abort   --tenant <uuid> --actor <user uuid>",
  "       pricing-cutover rollback --tenant <uuid> --actor <user uuid> [--dry-run] [--unpriced-on-error]",
  "                               [--accept-open-ended] [--max-seconds <60..3600>]",
].join("\n");

export type CutoverArgs =
  | { readonly command: "status"; readonly tenantId: string }
  | { readonly command: "abort"; readonly tenantId: string; readonly actorUserId: string }
  | {
      readonly command: "cutover" | "resume";
      readonly tenantId: string;
      readonly actorUserId: string;
      readonly evidenceFile: string;
      readonly runtimeRoles: readonly string[];
      readonly dryRun: boolean;
      readonly twoPhase: boolean;
      readonly allowIdleRoles: boolean;
      readonly maxSeconds: number;
    }
  | {
      readonly command: "rollback";
      readonly tenantId: string;
      readonly actorUserId: string;
      readonly dryRun: boolean;
      readonly unpricedOnError: boolean;
      readonly acceptOpenEnded: boolean;
      readonly maxSeconds: number;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_MAX_SECONDS = 600;

const FLAGS: Readonly<Record<CutoverArgs["command"], { values: string[]; booleans: string[] }>> = {
  status: { values: ["--tenant"], booleans: [] },
  abort: { values: ["--tenant", "--actor"], booleans: [] },
  cutover: { values: ["--tenant", "--actor", "--evidence", "--runtime-roles", "--max-seconds"], booleans: ["--dry-run", "--two-phase", "--allow-idle-roles"] },
  resume: { values: ["--tenant", "--actor", "--evidence", "--runtime-roles", "--max-seconds"], booleans: ["--allow-idle-roles"] },
  rollback: { values: ["--tenant", "--actor", "--max-seconds"], booleans: ["--dry-run", "--unpriced-on-error", "--accept-open-ended"] },
};

function maxSecondsOf(text: string | undefined): number | null {
  if (text === undefined) return DEFAULT_MAX_SECONDS;
  const n = /^\d{2,4}$/.test(text) ? Number(text) : 0;
  return n >= 60 && n <= 3600 ? n : null;
}

/** The arguments of a command that runs a transaction, after its tenant and actor. */
function parseRun(
  name: "cutover" | "resume" | "rollback",
  flags: ReadonlyMap<string, string>,
  who: { readonly tenantId: string; readonly actorUserId: string },
): CutoverArgs | null {
  const maxSeconds = maxSecondsOf(flags.get("--max-seconds"));
  if (maxSeconds === null) return null;
  const dryRun = flags.has("--dry-run");
  if (name === "rollback") {
    const unpricedOnError = flags.has("--unpriced-on-error");
    return { command: name, ...who, dryRun, unpricedOnError, acceptOpenEnded: flags.has("--accept-open-ended"), maxSeconds };
  }
  const evidenceFile = flags.get("--evidence") ?? "";
  const runtimeRoles = (flags.get("--runtime-roles") ?? "").split(",").map((r) => r.trim()).filter((r) => r !== "");
  if (evidenceFile === "" || runtimeRoles.length === 0) return null;
  return { command: name, ...who, evidenceFile, runtimeRoles, dryRun, twoPhase: flags.has("--two-phase"), allowIdleRoles: flags.has("--allow-idle-roles"), maxSeconds };
}

export function parseArgs(argv: readonly string[]): CutoverArgs | null {
  const [command, ...rest] = argv;
  if (command === undefined || !Object.hasOwn(FLAGS, command)) return null;
  const name = command as CutoverArgs["command"];
  const flags = readFlags(rest, new Set(FLAGS[name].values), new Set(FLAGS[name].booleans));
  if (flags === null) return null;
  const tenantId = (flags.get("--tenant") ?? "").toLowerCase();
  if (!UUID.test(tenantId)) return null;
  if (name === "status") return { command: name, tenantId };
  const actorUserId = (flags.get("--actor") ?? "").toLowerCase();
  if (!UUID.test(actorUserId)) return null;
  if (name === "abort") return { command: name, tenantId, actorUserId };
  return parseRun(name, flags, { tenantId, actorUserId });
}

/** The evidence file as JSON; its contents are checked by the cutover itself. */
export function parseEvidence(text: string): CutoverEvidence | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const v = value as { level?: unknown; items?: unknown } | null;
  if (v === null || typeof v !== "object") return null;
  if (v.level !== "rehearsal" && v.level !== "activation") return null;
  if (v.items === null || typeof v.items !== "object" || Array.isArray(v.items)) return null;
  return v as CutoverEvidence;
}

export interface CutoverCliIo {
  readonly out: (line: string) => void;
  readonly status: (args: Extract<CutoverArgs, { command: "status" }>) => Promise<CutoverStatus>;
  readonly run: (args: Exclude<CutoverArgs, { command: "status" }>) => Promise<CutoverOutcome>;
}

const EXIT_OF: Readonly<Record<CutoverOutcome["outcome"], number>> = {
  succeeded: EXIT.ok,
  dry_run: EXIT.ok,
  refused: EXIT.refused,
  failed: EXIT.failed,
  unknown: EXIT.unknown,
};

export async function runCutoverCli(argv: readonly string[], io: CutoverCliIo): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    io.out(USAGE);
    return EXIT.usage;
  }
  if (args.command === "status") {
    io.out(JSON.stringify({ tenantId: args.tenantId, ...(await io.status(args)) }));
    return EXIT.ok;
  }
  const result = await io.run(args);
  io.out(JSON.stringify({ tenantId: args.tenantId, command: args.command, ...result }));
  if (result.outcome === "unknown") {
    io.out("The answer to COMMIT was lost. Run `status` before anything else: do not repeat the command until it says where the tenant is.");
  }
  return EXIT_OF[result.outcome];
}
