/** RTV-21 — the argument, evidence and exit-code half of `pricing-cutover`; no database. */
import { EXIT, parseArgs, parseEvidence, runCutoverCli, USAGE, type CutoverCliIo } from "../../src/cli/pricing-cutover/cli";
import type { CutoverOutcome } from "../../src/pricing";

const TENANT = "0a000000-0000-7000-8000-0000000021a1";
const ACTOR = "0a000000-0000-7000-8000-0000000021ac";
const WHO = ["--tenant", TENANT, "--actor", ACTOR];
const CUTOVER = ["cutover", ...WHO, "--evidence", "e.json", "--runtime-roles", "dp_api, dp_worker"];

describe("parseArgs", () => {
  it("reads a cutover with its roles and the default time limit", () => {
    expect(parseArgs(CUTOVER)).toEqual({
      command: "cutover",
      tenantId: TENANT,
      actorUserId: ACTOR,
      evidenceFile: "e.json",
      runtimeRoles: ["dp_api", "dp_worker"],
      dryRun: false,
      twoPhase: false,
      allowIdleRoles: false,
      maxSeconds: 600,
    });
  });

  it("reads the other commands", () => {
    expect(parseArgs(["status", "--tenant", TENANT])).toEqual({ command: "status", tenantId: TENANT });
    expect(parseArgs(["abort", ...WHO])).toEqual({ command: "abort", tenantId: TENANT, actorUserId: ACTOR });
    expect(parseArgs(["rollback", ...WHO, "--unpriced-on-error", "--max-seconds", "60"])).toMatchObject({ unpricedOnError: true, maxSeconds: 60 });
  });

  it.each([
    ["no command", []],
    ["an unknown command", ["toString", ...WHO]],
    ["a cutover without evidence", ["cutover", ...WHO, "--runtime-roles", "dp_api"]],
    ["a cutover without runtime roles", ["cutover", ...WHO, "--evidence", "e.json"]],
    ["a resume with a dry run", ["resume", ...WHO, "--evidence", "e.json", "--runtime-roles", "dp_api", "--dry-run"]],
    ["a bad tenant", ["status", "--tenant", "x"]],
    ["a bad actor", ["abort", "--tenant", TENANT, "--actor", "x"]],
    ["too short a time limit", ["rollback", ...WHO, "--max-seconds", "59"]],
    ["too long a time limit", ["rollback", ...WHO, "--max-seconds", "3601"]],
  ])("refuses %s", (_name, argv) => {
    expect(parseArgs(argv)).toBeNull();
  });
});

describe("parseEvidence", () => {
  it("accepts a level with items", () => {
    expect(parseEvidence('{"level":"activation","items":{}}')).toEqual({ level: "activation", items: {} });
  });

  it.each(["not json", "null", "[]", '{"level":"other","items":{}}', '{"level":"rehearsal","items":[]}', '{"level":"rehearsal"}'])("refuses %s", (text) => {
    expect(parseEvidence(text)).toBeNull();
  });
});

describe("runCutoverCli", () => {
  const io = (outcome: CutoverOutcome["outcome"], lines: string[]): CutoverCliIo => ({
    out: (l) => lines.push(l),
    status: async () => {
      throw new Error("not asked");
    },
    run: async () => ({ outcome, runId: null, reason: null, report: {} }),
  });

  it.each([
    ["succeeded", EXIT.ok],
    ["dry_run", EXIT.ok],
    ["refused", EXIT.refused],
    ["failed", EXIT.failed],
    ["unknown", EXIT.unknown],
  ] as const)("exits for %s", async (outcome, code) => {
    const lines: string[] = [];
    expect(await runCutoverCli(["abort", ...WHO], io(outcome, lines))).toBe(code);
    expect(lines).toHaveLength(outcome === "unknown" ? 2 : 1);
  });

  it("prints the usage for bad arguments", async () => {
    const lines: string[] = [];
    expect(await runCutoverCli(["nothing"], io("succeeded", lines))).toBe(EXIT.usage);
    expect(lines).toEqual([USAGE]);
  });
});
