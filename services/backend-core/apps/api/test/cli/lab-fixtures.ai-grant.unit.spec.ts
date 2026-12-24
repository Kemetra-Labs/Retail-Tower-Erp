/**
 * RT-1641 — `lab-fixtures ai-grant`: parsing, every static guard family before any connection,
 * none at all for --dry-run, the database guards before any read or write, the trial revision it
 * publishes, and the skip when a preview trial is already in force.
 */
import { AI_GRANT_EXIT, AI_GRANT_PLAN, grantInForce, parseAiGrantArgs, type AiGrantDeps, type EffectiveGrant } from "../../src/cli/lab-fixtures/ai-grant";
import { runCli, type CliIo } from "../../src/cli/lab-fixtures/cli";
import { ENABLE_ENV, LAB_FIXTURE_TENANT_IDS, LAB_IDENTITY_PROJECT_IDS } from "../../src/cli/lab-fixtures/constants";
import { GuardRefusedError } from "../../src/cli/lab-fixtures/guards";

const TENANT = LAB_FIXTURE_TENANT_IDS[0] ?? "";
const STORE = "fa76847c-8a5a-4c2c-92a5-a91551f394d5";
const ACTOR = "0d000000-0000-7000-8000-000000001641";
const PROJECT = LAB_IDENTITY_PROJECT_IDS[0] ?? "";
const LAB_ENV = { [ENABLE_ENV]: "enabled" };
const NOW = new Date("2026-12-03T08:00:00.000Z");
const DAY = 86_400_000;

const ARGS = ["ai-grant", "--tenant", TENANT, "--store", STORE, "--actor", ACTOR, "--days", "14"];

function setup(opts: { env?: Record<string, string | undefined>; project?: string; deps?: Partial<AiGrantDeps> } = {}) {
  const lines: string[] = [];
  const calls: string[] = [];
  const deps: AiGrantDeps = {
    assertGuards: jest.fn(async () => {
      calls.push("guards");
    }),
    current: jest.fn(async () => {
      calls.push("current");
      return { headVersion: 2, effective: null };
    }),
    publish: jest.fn(async () => {
      calls.push("publish");
      return { entitlementVersion: 3 };
    }),
    now: () => NOW,
    ...opts.deps,
  };
  const close = jest.fn(async () => undefined);
  const connectAiGrant = jest.fn(async () => ({ deps, close }));
  const connect = jest.fn();
  const cli: CliIo = {
    env: opts.env ?? LAB_ENV,
    out: (l) => lines.push(l),
    providerProjectId: opts.project ?? PROJECT,
    connect,
    connectAiGrant,
  };
  const events = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { cli, deps, close, connect, connectAiGrant, calls, events };
}

describe("parseAiGrantArgs", () => {
  it("reads the four flags and --dry-run", () => {
    expect(parseAiGrantArgs([...ARGS.slice(1), "--dry-run"])).toEqual({
      tenantId: TENANT,
      storeId: STORE,
      actorUserId: ACTOR,
      days: 14,
      dryRun: true,
    });
  });

  it.each([
    ["a missing flag", ARGS.slice(1, -2)],
    ["an unknown flag", [...ARGS.slice(1), "--count", "1"]],
    ["a repeated flag", [...ARGS.slice(1), "--days", "2"]],
    ["a flag without a value", [...ARGS.slice(1, -1)]],
    ["a repeated --dry-run", [...ARGS.slice(1), "--dry-run", "--dry-run"]],
  ])("refuses %s", (_why, argv) => {
    expect(parseAiGrantArgs(argv)).toBeNull();
  });
});

describe("runCli ai-grant: guards before any connection", () => {
  it.each<[string, Parameters<typeof setup>[0], string[], string]>([
    ["the opt-in flag is missing", { env: {} }, ARGS, "environment"],
    ["the identity project is not the lab's", { project: "P-not-the-lab" }, ARGS, "identity"],
    ["the tenant is not allow-listed", {}, [...ARGS.slice(0, 2), "0e000000-0000-7000-8000-000000001641", ...ARGS.slice(3)], "tenant"],
    ["the actor is not a UUID", {}, [...ARGS.slice(0, 6), "admin", ...ARGS.slice(7)], "input"],
    ["the trial would be longer than 30 days", {}, [...ARGS.slice(0, 8), "31"], "input"],
    ["the trial has no length", {}, [...ARGS.slice(0, 8), "0"], "input"],
  ])("refuses when %s (exit 3, nothing connected)", async (_why, opts, argv, family) => {
    const s = setup(opts);
    expect(await runCli(argv, s.cli)).toBe(AI_GRANT_EXIT.guard);
    expect(s.connectAiGrant).not.toHaveBeenCalled();
    expect(s.events()).toEqual([expect.objectContaining({ event: "guard_refused", family })]);
  });

  it("prints usage for bad arguments (exit 2)", async () => {
    const s = setup();
    expect(await runCli(["ai-grant", "--tenant", TENANT], s.cli)).toBe(AI_GRANT_EXIT.usage);
    expect(s.connectAiGrant).not.toHaveBeenCalled();
  });

  it("--dry-run connects to nothing and writes nothing", async () => {
    const s = setup();
    expect(await runCli([...ARGS, "--dry-run"], s.cli)).toBe(AI_GRANT_EXIT.ok);
    expect(s.connectAiGrant).not.toHaveBeenCalled();
    expect(s.events()).toEqual([expect.objectContaining({ event: "ai_grant", outcome: "dry_run", planCode: "ai_preview", catalogVersion: 1 })]);
  });

  it("never reaches the cashier provisioner", async () => {
    const s = setup();
    await runCli(ARGS, s.cli);
    expect(s.connect).not.toHaveBeenCalled();
  });
});

describe("runCli ai-grant: the grant", () => {
  it("runs the database guards first, then publishes a trial on ai_preview@1 against the chain head", async () => {
    const s = setup();
    expect(await runCli(ARGS, s.cli)).toBe(AI_GRANT_EXIT.ok);
    expect(s.calls).toEqual(["guards", "current", "publish"]);
    const until = new Date(NOW.getTime() + 14 * DAY).toISOString();
    expect(s.deps.publish).toHaveBeenCalledWith({ expectedVersion: 2, effectiveUntil: until });
    expect(s.events()).toEqual([
      { event: "ai_grant", outcome: "granted", tenantId: TENANT, ...AI_GRANT_PLAN, state: "trial", entitlementVersion: 3, effectiveUntil: until },
    ]);
    expect(s.close).toHaveBeenCalled();
  });

  it("stops on a database guard refusal: nothing read or written (exit 3)", async () => {
    const s = setup({
      deps: {
        assertGuards: jest.fn(async () => {
          throw new GuardRefusedError("environment", "the connected database is not an allowlisted lab database");
        }),
      },
    });
    expect(await runCli(ARGS, s.cli)).toBe(AI_GRANT_EXIT.guard);
    expect(s.deps.current).not.toHaveBeenCalled();
    expect(s.deps.publish).not.toHaveBeenCalled();
    expect(s.close).toHaveBeenCalled();
  });

  it("leaves a preview trial that is in force for another day as it is", async () => {
    const effective: EffectiveGrant = { version: 3, state: "trial", ...AI_GRANT_PLAN, effectiveUntil: new Date(NOW.getTime() + 5 * DAY), overrideCount: 0 };
    const s = setup({ deps: { current: jest.fn(async () => ({ headVersion: 3, effective })) } });
    expect(await runCli(ARGS, s.cli)).toBe(AI_GRANT_EXIT.ok);
    expect(s.deps.publish).not.toHaveBeenCalled();
    expect(s.events()).toEqual([expect.objectContaining({ outcome: "already_in_force", entitlementVersion: 3 })]);
  });

  it("lets a service refusal (e.g. the actor is not a platform admin) surface as an error", async () => {
    const s = setup({
      deps: {
        current: jest.fn(async () => {
          throw new Error("only a platform admin may change AI entitlements");
        }),
      },
    });
    await expect(runCli(ARGS, s.cli)).rejects.toThrow("only a platform admin");
    expect(s.deps.publish).not.toHaveBeenCalled();
    expect(s.close).toHaveBeenCalled();
  });
});

describe("grantInForce", () => {
  const base: EffectiveGrant = { version: 1, state: "trial", ...AI_GRANT_PLAN, effectiveUntil: new Date(NOW.getTime() + 2 * DAY), overrideCount: 0 };
  it.each<[string, EffectiveGrant | null, boolean]>([
    ["no revision", null, false],
    ["a preview trial for two more days", base, true],
    ["a preview trial ending within a day", { ...base, effectiveUntil: new Date(NOW.getTime() + DAY - 1) }, false],
    ["another plan", { ...base, planCode: "core" }, false],
    ["another catalogue version", { ...base, catalogVersion: 2 }, false],
    ["a state other than trial", { ...base, state: "active" }, false],
    ["no end", { ...base, effectiveUntil: null }, false],
  ])("%s → %s", (_why, effective, expected) => {
    expect(grantInForce(effective, NOW)).toBe(expected);
  });
});
