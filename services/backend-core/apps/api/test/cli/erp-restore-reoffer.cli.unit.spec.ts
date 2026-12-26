/**
 * RTV-128 — the `erp-restore-reoffer` command (argument parsing, the report and its refusals), without a database.
 * The re-offer itself is covered over real Postgres by `erp-restore-reoffer.db.integration.spec.ts`.
 */
import { connectFromEnv } from "../../src/cli/erp-restore-reoffer";
import { EXIT, parseArgs, parseErpItems, parseErpLog, runRestoreReofferCli, type RestoreReofferIo } from "../../src/cli/erp-restore-reoffer/cli";
import type { MissingItemsReport, ReofferReport } from "../../src/erp-sync";

const TENANT = "0198b000-0000-7000-8000-0000000000aa";
const ACTOR = "0198b000-0000-7000-8000-0000000000ab";
const NOW = new Date("2027-01-10T12:00:00Z");
const SINCE = "2027-01-10T08:00:00+02:00";
const LIST = ["list", "--tenant", TENANT, "--since", SINCE];
const APPLY = ["apply", "--tenant", TENANT, "--since", SINCE, "--actor", ACTOR, "--expect", "2", "--reason", "RTV-128 drill"];

const row = (n: number, over: Partial<ReofferReport["rows"][number]> = {}): ReofferReport["rows"][number] => ({
  workItemRef: `0198b000-0000-7000-8000-00000000000${n}`,
  kind: "sale_post",
  sourceSystem: "pos",
  externalId: `sale-${n}`,
  storeId: "0198b000-0000-7000-8000-0000000000b1",
  documentRef: `{"doctype":"Sales Invoice","name":"SINV-${n}"}`,
  postedAt: "2027-01-10T07:00:00.000Z",
  ...over,
});
const REPORT: ReofferReport = { outcome: "listed", rows: [row(1), row(2, { kind: "reversal" })], otherKinds: [], unknownToRetailTower: [] };

function io(report: ReofferReport = REPORT, log = "") {
  const lines: string[] = [];
  const calls: unknown[] = [];
  let closed = 0;
  const value: RestoreReofferIo = {
    out: (line) => lines.push(line),
    now: () => NOW,
    readLog: () => log,
    connect: async () => ({
      run: async (input) => {
        calls.push(input);
        return report;
      },
      items: async () => ({ mode: "create" as const, asked: false, missing: [] }),
      close: async () => {
        closed += 1;
      },
    }),
  };
  return { value, lines, calls, closed: () => closed, text: () => lines.join("\n") };
}

describe("parseArgs", () => {
  it("reads list and apply", () => {
    expect(parseArgs(LIST, NOW)).toEqual({ command: "list", tenantId: TENANT, since: new Date(SINCE), erpLog: null, json: false });
    expect(parseArgs([...APPLY, "--json"], NOW)).toEqual({
      command: "apply", tenantId: TENANT, since: new Date(SINCE), erpLog: null, json: true,
      actorUserId: ACTOR, expect: 2, reason: "RTV-128 drill", othersDone: false,
    });
    expect(parseArgs([...APPLY, "--others-done"], NOW)).toMatchObject({ othersDone: true });
  });

  it.each([
    ["no command", []],
    ["an unknown command", ["go", ...LIST.slice(1)]],
    ["no tenant", ["list", "--since", SINCE]],
    ["a time without its offset", ["list", "--tenant", TENANT, "--since", "2027-01-10T08:00:00"]],
    ["an impossible time", ["list", "--tenant", TENANT, "--since", "2027-13-10T08:00:00Z"]],
    ["a time in the future", ["list", "--tenant", TENANT, "--since", "2027-01-11T08:00:00Z"]],
    ["apply flags on list", [...LIST, "--expect", "2"]],
    ["--others-done on list", [...LIST, "--others-done"]],
    ["apply without --expect", APPLY.filter((a) => a !== "--expect" && a !== "2")],
    ["a non-numeric --expect", APPLY.map((a) => (a === "2" ? "two" : a))],
    ["apply without an actor", APPLY.filter((a) => a !== "--actor" && a !== ACTOR)],
    ["a blank reason", APPLY.map((a) => (a === "RTV-128 drill" ? "  " : a))],
    ["a reason that is too long", APPLY.map((a) => (a === "RTV-128 drill" ? "x".repeat(201) : a))],
  ])("refuses %s", (_name, argv) => {
    expect(parseArgs(argv, NOW)).toBeNull();
  });
});

describe("parseErpLog", () => {
  it("reads source system, external id and document, and skips the header and blank lines", () => {
    expect(parseErpLog("source_system\texternal_id\tdocument_name\npos\tsale-1\tSINV-1\r\n\n")).toEqual([
      { sourceSystem: "pos", externalId: "sale-1", documentName: "SINV-1" },
    ]);
  });
  it("refuses a line that is not three columns, naming its number and not its content", () => {
    expect(() => parseErpLog("pos\tsale-1\tSINV-1\npos sale-2")).toThrow(/line 2/);
  });
  it("refuses an empty file, which would report every sale as missing", () => {
    expect(() => parseErpLog("source_system\texternal_id\tdocument_name\n")).toThrow(/no rows/);
  });
});

describe("runRestoreReofferCli", () => {
  it("prints the usage and never connects on bad arguments", async () => {
    const t = io();
    expect(await runRestoreReofferCli(["list"], t.value)).toBe(EXIT.usage);
    expect(t.text()).toMatch(/^usage:/);
    expect(t.calls).toEqual([]);
  });

  it("lists without applying and says how to apply", async () => {
    const t = io();
    expect(await runRestoreReofferCli(LIST, t.value)).toBe(EXIT.ok);
    expect(t.calls).toEqual([{ since: new Date(SINCE), erpLog: null, apply: null }]);
    expect(t.text()).toContain("2 posting(s)");
    expect(t.text()).toContain("sale-1");
    expect(t.text()).toContain("--expect 2");
    expect(t.closed()).toBe(1);
  });

  it("shows what ERPNext lacks, and what Retail Tower lacks, when given the ERPNext log", async () => {
    const t = io(
      { ...REPORT, rows: [row(1, { missingInErp: true }), row(2, { missingInErp: false })], unknownToRetailTower: [{ sourceSystem: "pos", externalId: "sale-9", documentName: "SINV-9" }] },
      "pos\tsale-2\tSINV-2\npos\tsale-9\tSINV-9\n",
    );
    expect(await runRestoreReofferCli([...LIST, "--erp-log", "-"], t.value)).toBe(EXIT.ok);
    expect((t.calls[0] as { erpLog: unknown[] }).erpLog).toHaveLength(2);
    expect(t.text()).toContain("1 of them missing in ERPNext");
    expect(t.text()).toContain("SINV-9");
  });

  it("applies with the actor, the expected count and the reason", async () => {
    const t = io({ ...REPORT, outcome: "reoffered" });
    expect(await runRestoreReofferCli(APPLY, t.value)).toBe(EXIT.ok);
    expect(t.calls).toEqual([{ since: new Date(SINCE), erpLog: null, apply: { actorUserId: ACTOR, expect: 2, reason: "RTV-128 drill", othersDone: false } }]);
    expect(t.text()).toContain("offered again");
  });

  it.each([["count_changed"], ["other_kinds"]] as const)("reports a refusal (%s) with its own exit code", async (reason) => {
    const t = io({ ...REPORT, outcome: "refused", reason, otherKinds: [{ kind: "inventory_count", count: 3 }] });
    expect(await runRestoreReofferCli(APPLY, t.value)).toBe(EXIT.refused);
    expect(t.text()).toContain("nothing was changed");
    expect(t.text()).toContain("inventory_count");
  });

  it("prints one JSON line with --json", async () => {
    const t = io();
    await runRestoreReofferCli([...LIST, "--json"], t.value);
    expect(JSON.parse(t.lines[0]!)).toMatchObject({ tenantId: TENANT, outcome: "listed", rows: [{ externalId: "sale-1" }, {}] });
  });

  it("closes the session when the run fails", async () => {
    const t = io();
    let closed = 0;
    const failing = { ...t.value, connect: async () => ({ run: () => Promise.reject(new Error("boom")), items: () => Promise.reject(new Error("boom")), close: async () => void (closed += 1) }) };
    await expect(runRestoreReofferCli(LIST, failing)).rejects.toThrow("boom");
    expect(closed).toBe(1);
  });

  it("needs DATABASE_URL", async () => {
    await expect(connectFromEnv({})(TENANT)).rejects.toThrow("DATABASE_URL is required");
  });
});

// RTV-149: the linked Items the restored ERPNext does not have.
describe("items", () => {
  const ITEMS = ["items", "--tenant", TENANT, "--erp-items", "-"];
  const ASK = [...ITEMS, "--ask", "--actor", ACTOR];
  const missing = (over: Partial<MissingItemsReport> = {}): MissingItemsReport => ({
    mode: "create",
    asked: false,
    missing: [{ productId: "p1", name: "Tea", itemCode: "RT-1", canBeMadeAgain: true }],
    ...over,
  });

  it("reads the list and the question", () => {
    expect(parseArgs(ITEMS, NOW)).toEqual({ command: "items", tenantId: TENANT, erpItems: "-", askAs: null, json: false });
    expect(parseArgs([...ASK, "--json"], NOW)).toMatchObject({ askAs: ACTOR, json: true });
  });

  it.each([
    ["no Item list", ["items", "--tenant", TENANT]],
    ["no tenant", ["items", "--erp-items", "-"]],
    ["--ask without a person", [...ITEMS, "--ask"]],
    ["a person without --ask", [...ITEMS, "--actor", ACTOR]],
    ["a person who is not an id", [...ITEMS, "--ask", "--actor", "me"]],
    ["a --since", [...ITEMS, "--since", SINCE]],
  ])("refuses %s", (_name, argv) => {
    expect(parseArgs(argv, NOW)).toBeNull();
  });

  it("reads only the runbook's export", () => {
    expect(parseErpItems("item_code\r\nRT-1\n Two words \n\n")).toEqual(["RT-1", " Two words "]);
    expect(parseErpItems("item_code\n")).toEqual([]);
    expect(() => parseErpItems("")).toThrow("does not start");
    expect(() => parseErpItems("source_system\texternal_id\tdocument_name\n")).toThrow("does not start");
  });

  it.each<[string, string[], Partial<MissingItemsReport>, string]>([
    ["nothing is missing", ITEMS, { missing: [] }, "Every linked Item is in ERPNext."],
    ["listed only", ITEMS, {}, "Nothing was changed."],
    ["asked", ASK, { asked: true }, "Run the item setup job"],
    ["asked without the approval", ASK, { asked: true, mode: "check" }, "creating is not approved for this company (mode: check)"],
    [
      "only by hand",
      ITEMS,
      { missing: [{ productId: "p2", name: "Milk", itemCode: "MILK", canBeMadeAgain: false }] },
      "by hand",
    ],
  ])("says what comes next when %s", async (_name, argv, over, expected) => {
    const t = io();
    const connect = t.value.connect;
    const asked: unknown[] = [];
    const value: RestoreReofferIo = {
      ...t.value,
      readLog: () => "item_code\nHAND\n",
      connect: async (tenantId) => ({
        ...(await connect(tenantId)),
        items: async (input) => {
          asked.push(input);
          return missing(over);
        },
      }),
    };
    expect(await runRestoreReofferCli(argv, value)).toBe(EXIT.ok);
    expect(asked).toEqual([{ erpItems: ["HAND"], ask: argv === ASK ? { actorUserId: ACTOR } : null }]);
    expect(t.text()).toContain(expected);
    expect(t.closed()).toBe(1);
  });
});
