/**
 * erp-restore-reoffer — RTV-128. The database-free part of the operator command that finds the sales and returns
 * ERPNext may have lost in a restore, and offers them to the Connector again: argument parsing, the ERPNext log reader
 * and the report. `../erp-restore-reoffer.ts` wires the database.
 *
 * The report holds ids, document names and times only (no price, no customer).
 */
import type { ErpLogEntry, ReofferInput, ReofferReport } from "../../erp-sync";
import { readFlags } from "../cli-flags";

export const EXIT = { ok: 0, usage: 2, refused: 3 } as const;

interface CommonArgs {
  readonly tenantId: string;
  readonly since: Date;
  readonly erpLog: string | null;
  readonly json: boolean;
}
export type ParsedArgs =
  | ({ readonly command: "list" } & CommonArgs)
  | ({ readonly command: "apply"; readonly actorUserId: string; readonly expect: number; readonly reason: string; readonly othersDone: boolean } & CommonArgs);

export interface RestoreReofferIo {
  readonly out: (line: string) => void;
  readonly now: () => Date;
  /** The text of the ERPNext log; `-` is standard input. */
  readonly readLog: (path: string) => string;
  readonly connect: (tenantId: string) => Promise<{
    run: (input: Omit<ReofferInput, "tenantId">) => Promise<ReofferReport>;
    close: () => Promise<void>;
  }>;
}

const USAGE =
  "usage: erp-restore-reoffer list --tenant <uuid> --since <ISO time with offset> [--erp-log <file or ->] [--json]\n" +
  "       erp-restore-reoffer apply --tenant <uuid> --since <ISO time with offset> --actor <user uuid> " +
  '--expect <count from list> --reason "<why>" [--others-done] [--erp-log <file or ->] [--json]';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const LIST_FLAGS = new Set(["--tenant", "--since", "--erp-log"]);
const APPLY_FLAGS = new Set([...LIST_FLAGS, "--actor", "--expect", "--reason"]);
const LIST_BARE = new Set(["--json"]);
const APPLY_BARE = new Set([...LIST_BARE, "--others-done"]);
const REASON_MAX = 200;
const LOG_HEADER = "source_system\texternal_id\tdocument_name";

export function parseArgs(argv: readonly string[], now: Date): ParsedArgs | null {
  const [command, ...rest] = argv;
  if (command !== "list" && command !== "apply") return null;
  const flags = command === "apply" ? readFlags(rest, APPLY_FLAGS, APPLY_BARE) : readFlags(rest, LIST_FLAGS, LIST_BARE);
  if (flags === null) return null;
  const tenantId = flags.get("--tenant") ?? "";
  const since = flags.get("--since") ?? "";
  const at = new Date(since);
  if (!UUID.test(tenantId) || !ISO_WITH_OFFSET.test(since) || Number.isNaN(at.getTime()) || at > now) return null;
  const common = { tenantId: tenantId.toLowerCase(), since: at, erpLog: flags.get("--erp-log") ?? null, json: flags.has("--json") };
  if (command === "list") return { command, ...common };
  const decision = parseDecision(flags);
  return decision && { command, ...common, ...decision };
}

/** What only `apply` takes: who, how many, and why. */
function parseDecision(flags: ReadonlyMap<string, string>) {
  const actorUserId = flags.get("--actor") ?? "";
  const expect = flags.get("--expect") ?? "";
  const reason = (flags.get("--reason") ?? "").trim();
  if (!UUID.test(actorUserId) || !/^\d{1,9}$/.test(expect) || reason === "" || reason.length > REASON_MAX) return null;
  return { actorUserId: actorUserId.toLowerCase(), expect: Number(expect), reason, othersDone: flags.has("--others-done") };
}

/** The runbook's export: three tab-separated columns, with or without the header line. */
export function parseErpLog(text: string): ErpLogEntry[] {
  const entries: ErpLogEntry[] = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === "" || line === LOG_HEADER) continue;
    const [sourceSystem, externalId, documentName, ...extra] = line.split("\t");
    if (!sourceSystem || !externalId || !documentName || extra.length > 0) {
      throw new Error(`the ERPNext log is not three tab-separated columns at line ${i + 1}`);
    }
    entries.push({ sourceSystem, externalId, documentName });
  }
  if (entries.length === 0) throw new Error("the ERPNext log has no rows");
  return entries;
}

function closingLine(report: ReofferReport): string {
  if (report.outcome === "reoffered") {
    return "All of them are offered again. The Connector keeps an invoice that survived and makes a missing one once.";
  }
  if (report.outcome === "listed") {
    return `Nothing was changed. To offer them again: apply, with the same --since and --expect ${report.rows.length}.`;
  }
  return report.reason === "other_kinds"
    ? "Refused, nothing was changed: documents this command does not cover were also posted in this window. " +
        "Check each one in ERPNext, enter the missing ones by hand, then add --others-done."
    : "Refused, nothing was changed: the number of postings is not the one given with --expect. List again.";
}

function printText(out: RestoreReofferIo["out"], args: ParsedArgs, report: ReofferReport): void {
  const missing = report.rows.filter((r) => r.missingInErp).length;
  out(
    `tenant ${args.tenantId}: ${report.rows.length} posting(s) posted to ERPNext since ${args.since.toISOString()}` +
      (args.erpLog === null ? "" : `, ${missing} of them missing in ERPNext`),
  );
  for (const r of report.rows) {
    out(`  ${r.postedAt ?? "no time"}  ${r.kind}  ${r.externalId}  ${r.documentRef}${r.missingInErp ? "  MISSING in ERPNext" : ""}`);
  }
  for (const o of report.otherKinds) out(`  not covered by this command: ${o.count} ${o.kind}`);
  for (const e of report.unknownToRetailTower) out(`  in ERPNext but unknown to this company: ${e.documentName} (${e.externalId})`);
  out(closingLine(report));
}

export async function runRestoreReofferCli(argv: readonly string[], io: RestoreReofferIo): Promise<number> {
  const args = parseArgs(argv, io.now());
  if (args === null) {
    io.out(USAGE);
    return EXIT.usage;
  }
  const erpLog = args.erpLog === null ? null : parseErpLog(io.readLog(args.erpLog));
  const session = await io.connect(args.tenantId);
  try {
    const report = await session.run({
      since: args.since,
      erpLog,
      apply:
        args.command === "apply"
          ? { actorUserId: args.actorUserId, expect: args.expect, reason: args.reason, othersDone: args.othersDone }
          : null,
    });
    if (args.json) io.out(JSON.stringify({ tenantId: args.tenantId, ...report }));
    else printText(io.out, args, report);
    return report.outcome === "refused" ? EXIT.refused : EXIT.ok;
  } finally {
    await session.close();
  }
}
