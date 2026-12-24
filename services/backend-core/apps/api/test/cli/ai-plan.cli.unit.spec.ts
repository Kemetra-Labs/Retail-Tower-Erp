/**
 * RTV-62: the `ai-plan` operator CLI without a database: arguments, the end date rules checked before any
 * connection, what each command refuses, and that a dry run or a repeated command writes nothing.
 */
import { connectFromEnv } from "../../src/cli/ai-plan";
import { AI_PLAN, EXIT, parseArgs, runAiPlanCli, type AiPlanSession } from "../../src/cli/ai-plan/cli";
import type { CurrentRevision } from "../../src/ai-entitlements";

const TENANT = "0a000000-0000-7000-8000-000000006201";
const ACTOR = "0a000000-0000-7000-8000-0000000062a1";
const NOW = new Date("2027-01-05T09:00:00.000Z");
const UNTIL = "2027-01-19T22:00:00.000Z";

const IDS = ["--tenant", TENANT, "--actor", ACTOR];
const GRANT = ["grant", ...IDS, "--until", UNTIL, "--reason", "pilot shop"];
const REVOKE = ["revoke", ...IDS, "--reason", "pilot over"];

type Effective = NonNullable<CurrentRevision["effective"]>;
const trial = (over: Partial<Effective> = {}): Effective => ({
  version: 3,
  state: "trial",
  ...AI_PLAN,
  effectiveUntil: new Date(UNTIL),
  overrideCount: 0,
  ...over,
});

function setup(current: CurrentRevision = { headVersion: 0, effective: null }, tenant: { name: string; status: string } | null = { name: "Shop A", status: "active" }) {
  const lines: string[] = [];
  const session = {
    tenant: jest.fn(async () => tenant),
    current: jest.fn(async () => current),
    publish: jest.fn(async (_input: Parameters<AiPlanSession["publish"]>[0]) => ({ entitlementVersion: current.headVersion + 1 })),
    close: jest.fn(async () => undefined),
  };
  const connect = jest.fn(async () => session);
  const run = (argv: string[]) => runAiPlanCli(argv, { out: (l) => lines.push(l), now: () => NOW, connect });
  return { run, session, connect, last: () => JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>, lines };
}

describe("parseArgs", () => {
  it.each<[string, string[]]>([
    ["no command", []],
    ["an unknown command", ["enable", ...IDS]],
    ["a tenant that is not a UUID", ["show", "--tenant", "shop-a", "--actor", ACTOR]],
    ["no actor", ["show", "--tenant", TENANT]],
    ["a grant without an end date", ["grant", ...IDS, "--reason", "pilot"]],
    ["a grant without a reason", ["grant", ...IDS, "--until", UNTIL]],
    ["a revoke without a reason", ["revoke", ...IDS]],
    ["a blank reason", ["revoke", ...IDS, "--reason", "  "]],
    ["a reason over 500 characters", ["revoke", ...IDS, "--reason", "x".repeat(501)]],
    ["an end date on a revoke", [...REVOKE, "--until", UNTIL]],
    ["a reason on a show", ["show", ...IDS, "--reason", "look"]],
    ["a grant whose forgotten reason would swallow --dry-run", ["grant", ...IDS, "--until", UNTIL, "--reason", "--dry-run"]],
    ["a revoke whose forgotten reason would swallow --dry-run", ["revoke", ...IDS, "--reason", "--dry-run"]],
    ["a repeated flag", [...REVOKE, "--reason", "again"]],
  ])("refuses %s", async (_why, argv) => {
    expect(parseArgs(argv)).toBeNull();
    const t = setup();
    expect(await t.run(argv)).toBe(EXIT.usage);
    expect(t.connect).not.toHaveBeenCalled();
  });
});

describe("the end date, checked before any connection", () => {
  it.each<[string, string]>([
    ["a date without a time and zone", "2027-01-19"],
    ["a time without a zone", "2027-01-19T22:00:00"],
    ["a day that does not exist", "2027-02-30T22:00:00Z"],
    ["a month that does not exist", "2027-13-01T00:00:00Z"],
    ["a day past the end of January", "2027-01-32T00:00:00Z"],
    ["an hour that does not exist", "2027-01-19T25:00:00Z"],
    ["now", NOW.toISOString()],
    ["the past", "2027-01-04T09:00:00Z"],
    ["more than 92 days ahead", "2027-04-07T09:00:01Z"],
  ])("refuses %s", async (_why, until) => {
    const t = setup();
    expect(await t.run(["grant", ...IDS, "--until", until, "--reason", "pilot"])).toBe(EXIT.refused);
    expect(t.last()).toMatchObject({ outcome: "refused", reason: "end_date" });
    expect(t.connect).not.toHaveBeenCalled();
  });

  it("accepts exactly 92 days, and a zone offset as the same instant", async () => {
    expect(await setup().run(["grant", ...IDS, "--until", "2027-04-07T09:00:00Z", "--reason", "pilot"])).toBe(EXIT.ok);
    const t = setup();
    await t.run(["grant", ...IDS, "--until", "2027-01-20T00:00:00+02:00", "--reason", "pilot"]);
    expect(t.session.publish).toHaveBeenCalledWith(expect.objectContaining({ effectiveUntil: UNTIL }));
  });
});

describe("grant", () => {
  it("publishes a trial on the AI plan with the end date and the reason, and names the shop", async () => {
    const t = setup({ headVersion: 2, effective: trial({ version: 2, state: "none", planCode: null, catalogVersion: null, effectiveUntil: null }) });
    expect(await t.run(GRANT)).toBe(EXIT.ok);
    expect(t.session.publish).toHaveBeenCalledWith({ expectedVersion: 2, state: "trial", ...AI_PLAN, effectiveUntil: UNTIL, reason: "pilot shop" });
    expect(t.last()).toMatchObject({ outcome: "granted", tenantId: TENANT, tenantName: "Shop A", entitlementVersion: 3, effectiveUntil: UNTIL });
    expect(t.session.close).toHaveBeenCalledTimes(1);
  });

  it("changes the end date of a grant in force", async () => {
    const t = setup({ headVersion: 3, effective: trial({ effectiveUntil: new Date("2027-01-10T00:00:00Z") }) });
    expect(await t.run(GRANT)).toBe(EXIT.ok);
    expect(t.session.publish).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 3, effectiveUntil: UNTIL }));
  });

  it("writes nothing when the same grant is already in force (a retry)", async () => {
    const t = setup({ headVersion: 3, effective: trial() });
    expect(await t.run(GRANT)).toBe(EXIT.ok);
    expect(t.last()).toMatchObject({ outcome: "already_in_force", entitlementVersion: 3 });
    expect(t.session.publish).not.toHaveBeenCalled();
  });

  it("moves a grant on the older plan version to this one", async () => {
    const t = setup({ headVersion: 3, effective: trial({ catalogVersion: 1 }) });
    await t.run(GRANT);
    expect(t.session.publish).toHaveBeenCalledTimes(1);
  });

  it("a dry run says what it would do and writes nothing", async () => {
    const t = setup();
    expect(await t.run([...GRANT, "--dry-run"])).toBe(EXIT.ok);
    expect(t.last()).toMatchObject({ outcome: "would_grant", tenantName: "Shop A", effectiveUntil: UNTIL });
    expect(t.session.publish).not.toHaveBeenCalled();
  });

  it.each<[string, Parameters<typeof setup>, string]>([
    ["an unknown shop", [undefined, null], "unknown_tenant"],
    ["a suspended shop", [undefined, { name: "Shop A", status: "suspended" }], "tenant_not_active"],
    ["another plan in force", [{ headVersion: 1, effective: trial({ planCode: "ai_paid", catalogVersion: 1, state: "active", effectiveUntil: null }) }], "other_plan_in_force"],
    ["a shop with overrides, which a new grant would drop", [{ headVersion: 3, effective: trial({ overrideCount: 1 }) }], "has_overrides"],
    ["a change that is scheduled for later", [{ headVersion: 4, effective: trial() }], "scheduled_change"],
  ])("refuses %s and writes nothing", async (_why, args, reason) => {
    const t = setup(...args);
    expect(await t.run(GRANT)).toBe(EXIT.refused);
    expect(t.last()).toMatchObject({ outcome: "refused", reason });
    expect(t.session.publish).not.toHaveBeenCalled();
    expect(t.session.close).toHaveBeenCalledTimes(1);
  });
});

describe("revoke", () => {
  it.each<[string, CurrentRevision, string?]>([
    ["a grant in force", { headVersion: 3, effective: trial() }],
    ["any other plan in force", { headVersion: 3, effective: trial({ planCode: "ai_paid", state: "active", effectiveUntil: null }) }],
    ["a scheduled grant, before it starts", { headVersion: 1, effective: null }],
    ["a plan past its end date by this clock (the database's may be behind)", { headVersion: 3, effective: trial({ effectiveUntil: NOW }) }],
    ["a grant of a suspended shop", { headVersion: 3, effective: trial() }, "suspended"],
  ])("closes %s at once with state none", async (_why, current, status = "active") => {
    const t = setup(current, { name: "Shop A", status });
    expect(await t.run(REVOKE)).toBe(EXIT.ok);
    expect(t.session.publish).toHaveBeenCalledWith({
      expectedVersion: current.headVersion,
      state: "none",
      planCode: null,
      catalogVersion: null,
      effectiveUntil: null,
      reason: "pilot over",
    });
    expect(t.last()).toMatchObject({ outcome: "revoked", tenantName: "Shop A" });
  });

  it.each<[string, CurrentRevision]>([
    ["never granted", { headVersion: 0, effective: null }],
    ["already revoked", { headVersion: 4, effective: trial({ version: 4, state: "none", planCode: null, catalogVersion: null, effectiveUntil: null }) }],
    ["cancelled", { headVersion: 3, effective: trial({ state: "cancelled" }) }],
  ])("writes nothing when the plan is %s", async (_why, current) => {
    const t = setup(current);
    expect(await t.run(REVOKE)).toBe(EXIT.ok);
    expect(t.last()).toMatchObject({ outcome: "already_off" });
    expect(t.session.publish).not.toHaveBeenCalled();
  });

  it("a dry run writes nothing", async () => {
    const t = setup({ headVersion: 3, effective: trial() });
    expect(await t.run([...REVOKE, "--dry-run"])).toBe(EXIT.ok);
    expect(t.last()).toMatchObject({ outcome: "would_revoke" });
    expect(t.session.publish).not.toHaveBeenCalled();
  });
});

describe("show", () => {
  it.each<[string, CurrentRevision, Record<string, unknown>]>([
    ["on", { headVersion: 3, effective: trial() }, { inForce: true, scheduledChange: false, state: "trial", effectiveUntil: UNTIL }],
    ["off", { headVersion: 0, effective: null }, { inForce: false, scheduledChange: false, state: "none", effectiveUntil: null }],
    ["ended", { headVersion: 3, effective: trial({ effectiveUntil: NOW }) }, { inForce: false, state: "trial" }],
    ["scheduled", { headVersion: 1, effective: null }, { inForce: false, scheduledChange: true }],
  ])("says when the plan is %s", async (_why, current, expected) => {
    const t = setup(current);
    expect(await t.run(["show", ...IDS])).toBe(EXIT.ok);
    expect(t.last()).toMatchObject({ command: "show", tenantName: "Shop A", ...expected });
    expect(t.session.publish).not.toHaveBeenCalled();
  });
});

it("closes the connection when a step fails, and lets the error through", async () => {
  const t = setup();
  t.session.current.mockRejectedValue(new Error("boom"));
  await expect(t.run(GRANT)).rejects.toThrow("boom");
  expect(t.session.close).toHaveBeenCalledTimes(1);
});

it("fails closed without a DATABASE_URL, before opening any connection", async () => {
  await expect(connectFromEnv({})({ tenantId: TENANT, actorUserId: ACTOR })).rejects.toThrow("DATABASE_URL is required");
});
