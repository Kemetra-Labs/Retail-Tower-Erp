/**
 * RT-1485 PR-11 core — the read-only equivalence sweep CLI: argument parsing, report and exit codes.
 * RTV-19 A1b — the `nightly` mode over a listed set of tenants.
 */
import { parseNightlyArgs, parseSweepArgs, runSweepCli, SWEEP_EXIT, SWEEP_USAGE } from "../../src/cli/pricing-equivalence-sweep";
import type { SweepResult } from "../../src/pricing";

const TENANT = "0E000000-0000-7000-8000-000000000001";

const report = (over: Partial<Extract<SweepResult, { tenantId: string }>> = {}): SweepResult => ({
  tenantId: TENANT.toLowerCase(),
  at: "2026-11-23T10:00:00.000Z",
  headRevision: 2,
  watermark: 41,
  bookZone: "Europe/London",
  stores: 1,
  products: 2,
  pairs: 4,
  counts: { equal: 4, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 0 },
  wireAmount: { checked: 4, mismatches: 0, samples: [] },
  projection: { checked: 2, mismatches: 0, samples: [] },
  futureBoundary: null,
  cutoverReady: true,
  samples: [],
  ...over,
});

async function cli(argv: string[], result: SweepResult = report()) {
  const lines: string[] = [];
  const calls: unknown[] = [];
  const code = await runSweepCli(argv, {
    out: (l) => lines.push(l),
    run: async (a) => {
      calls.push(a);
      return result;
    },
  });
  return { code, lines, calls };
}

describe("parseSweepArgs", () => {
  it("reads the tenant (lower-cased), the sample size and --json", () => {
    expect(parseSweepArgs(["run", "--tenant", TENANT])).toEqual({ tenantId: TENANT.toLowerCase(), sample: 20, json: false });
    expect(parseSweepArgs(["run", "--json", "--sample", "200", "--tenant", TENANT])).toEqual({ tenantId: TENANT.toLowerCase(), sample: 200, json: true });
  });

  it.each([
    [[]],
    [["sweep", "--tenant", TENANT]],
    [["run"]],
    [["run", "--tenant", "not-a-uuid"]],
    [["run", "--tenant", TENANT, "--sample", "0"]],
    [["run", "--tenant", TENANT, "--sample", "201"]],
    [["run", "--tenant", TENANT, "--sample", "1e2"]],
    [["run", "--tenant", TENANT, "--tenant", TENANT]],
    [["run", "--tenant", TENANT, "--write"]],
    [["run", "--tenant"]],
  ])("refuses %j", (argv) => {
    expect(parseSweepArgs(argv)).toBeNull();
  });
});

describe("runSweepCli", () => {
  it("prints usage and exits 2 without running anything", async () => {
    const r = await cli(["run"]);
    expect([r.code, r.lines, r.calls]).toEqual([SWEEP_EXIT.usage, [SWEEP_USAGE], []]);
  });

  it("exits 0 when no cutover-blocking class has a pair", async () => {
    const r = await cli(["run", "--tenant", TENANT]);
    expect(r.code).toBe(SWEEP_EXIT.ok);
    expect(r.lines).toContain("equal 4 · reason_only 0 · import_lag 0 · blocked_exception 0 · unexplained 0");
    expect(r.lines.at(-1)).toBe("cutover classes: none");
  });

  it("exits 4 and lists the sample pairs when a blocking class has pairs", async () => {
    const r = await cli(
      ["run", "--tenant", TENANT],
      report({
        counts: { equal: 3, reason_only: 0, import_lag: 1, blocked_exception: 0, unexplained: 0 },
        cutoverReady: false,
        samples: [{ store: "book", productId: "p1", cls: "import_lag", legacy: "priced", pricing: "priced" }],
      }),
    );
    expect(r.code).toBe(SWEEP_EXIT.blocked);
    expect(r.lines).toContain("  import_lag: store book product p1 (legacy priced, pricing priced)");
  });

  it("prints the wire-amount check and exits 4 on a wire mismatch alone", async () => {
    const r = await cli(
      ["run", "--tenant", TENANT],
      report({
        wireAmount: { checked: 4, mismatches: 1, samples: [{ store: "book", productId: "p1", legacy: "priced", pricing: "priced" }] },
        cutoverReady: false,
      }),
    );
    expect(r.code).toBe(SWEEP_EXIT.blocked);
    expect(r.lines).toContain("wire amount: 4 pairs checked, 1 mismatches");
    expect(r.lines).toContain("  wire_amount_mismatch: store book product p1 (legacy priced, pricing priced)");
  });

  it("prints the projection check and exits 4 on a projection mismatch alone (RTV-19 A2)", async () => {
    const r = await cli(
      ["run", "--tenant", TENANT],
      report({
        projection: { checked: 2, mismatches: 1, samples: [{ store: "s1", productId: "p1", legacy: "priced", pricing: "priced" }] },
        cutoverReady: false,
      }),
    );
    expect(r.code).toBe(SWEEP_EXIT.blocked);
    expect(r.lines).toContain("projection: 2 pairs checked, 1 mismatches");
    expect(r.lines).toContain("  projection_mismatch: store s1 product p1 (legacy priced, pricing priced)");
  });

  it("prints the next-future-boundary pass and exits 4 when it blocks", async () => {
    const r = await cli(
      ["run", "--tenant", TENANT],
      report({
        futureBoundary: {
          at: "2026-12-01T00:00:00.000Z",
          pairs: 4,
          counts: { equal: 3, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 1 },
          wireAmount: { checked: 4, mismatches: 0, samples: [] },
          projection: { checked: 2, mismatches: 0, samples: [] },
          cutoverReady: false,
          samples: [{ store: "book", productId: "p2", cls: "unexplained", legacy: "priced", pricing: "priced" }],
        },
        cutoverReady: false,
      }),
    );
    expect(r.code).toBe(SWEEP_EXIT.blocked);
    expect(r.lines).toContain(
      "next future event boundary 2026-12-01T00:00:00.000Z: equal 3 · reason_only 0 · import_lag 0 · blocked_exception 0 · unexplained 1",
    );
    expect(r.lines).toContain("wire amount at the boundary: 4 pairs checked, 0 mismatches");
    expect(r.lines).toContain("projection at the boundary: 2 pairs checked, 0 mismatches");
  });

  it("exits 3 for a tenant never imported; --json prints the result as is", async () => {
    expect((await cli(["run", "--tenant", TENANT], { refused: "not_imported" })).code).toBe(SWEEP_EXIT.refused);
    const json = await cli(["run", "--tenant", TENANT, "--json"], { refused: "not_imported" });
    expect(json.lines).toEqual([JSON.stringify({ refused: "not_imported" })]);
    const ok = await cli(["run", "--tenant", TENANT, "--json"]);
    expect(ok.lines).toEqual([JSON.stringify(report())]);
  });

  it("propagates a failure of the run", async () => {
    await expect(runSweepCli(["run", "--tenant", TENANT], { out: () => undefined, run: () => Promise.reject(new Error("boom")) })).rejects.toThrow("boom");
  });
});

describe("nightly (RTV-19 A1b)", () => {
  const T2 = "0e000000-0000-7000-8000-000000000002";
  const T3 = "0e000000-0000-7000-8000-000000000003";
  const t1 = TENANT.toLowerCase();

  /** Runs `nightly` with one scripted answer per tenant id. */
  async function nightly(argv: string[], answers: Record<string, SweepResult | Error>) {
    const lines: string[] = [];
    const calls: unknown[] = [];
    const code = await runSweepCli(argv, {
      out: (l) => lines.push(l),
      run: async (a) => {
        calls.push(a);
        const answer = answers[a.tenantId]!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    return { code, calls, lines: lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
  }

  it("parses a comma list of distinct, lower-cased tenants and rejects a bad one", () => {
    expect(parseNightlyArgs(["nightly", "--tenants", `${TENANT},${T2}, ${TENANT}`])).toEqual({ tenantIds: [t1, T2], sample: 20 });
    expect(parseNightlyArgs(["nightly", "--tenants", `${T2}`, "--sample", "5"])).toEqual({ tenantIds: [T2], sample: 5 });
    for (const argv of [["nightly"], ["nightly", "--tenants", ""], ["nightly", "--tenants", `${T2},nope`], ["nightly", "--tenants", T2, "--json"], ["run", "--tenants", T2]]) {
      expect(parseNightlyArgs(argv)).toBeNull();
    }
  });

  it("sweeps every tenant, one JSON line each, with the shadow-window verdict; exits 0 when all are clean", async () => {
    const r = await nightly(["nightly", "--tenants", `${t1},${T2}`], { [t1]: report(), [T2]: report({ tenantId: T2 }) });
    expect(r.code).toBe(SWEEP_EXIT.ok);
    expect(r.calls).toEqual([{ tenantId: t1, sample: 20, json: true, legacyOnly: true }, { tenantId: T2, sample: 20, json: true, legacyOnly: true }]);
    expect(r.lines.map((l) => [l["tenantId"], l["shadowWindowOk"], l["cutoverReady"]])).toEqual([[t1, true, true], [T2, true, true]]);
  });

  it("an unexplained pair in either pass fails the shadow window and exits 4", async () => {
    const atBoundary = report({
      cutoverReady: false,
      futureBoundary: { at: "2026-11-24T00:00:00.000Z", pairs: 4, counts: { equal: 3, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 1 }, wireAmount: { checked: 3, mismatches: 0, samples: [] }, projection: { checked: 2, mismatches: 0, samples: [] }, cutoverReady: false, samples: [] },
    });
    const lagOnly = report({ tenantId: T2, cutoverReady: false, counts: { equal: 3, reason_only: 0, import_lag: 1, blocked_exception: 0, unexplained: 0 } });
    const r = await nightly(["nightly", "--tenants", `${t1},${T2}`], { [t1]: atBoundary, [T2]: lagOnly });
    expect(r.code).toBe(SWEEP_EXIT.blocked);
    expect(r.lines.map((l) => l["shadowWindowOk"])).toEqual([false, true]);
  });

  it("a projection mismatch in either pass fails the shadow window (RTV-19 A2)", async () => {
    const bad = { checked: 2, mismatches: 1, samples: [] };
    const clean = report();
    if ("refused" in clean) throw new Error("fixture");
    const now = report({ projection: bad, cutoverReady: false });
    const later = report({ tenantId: T2, cutoverReady: false, futureBoundary: { ...clean, at: "2026-11-24T00:00:00.000Z", projection: bad, cutoverReady: false } });
    const r = await nightly(["nightly", "--tenants", `${t1},${T2}`], { [t1]: now, [T2]: later });
    expect(r.code).toBe(SWEEP_EXIT.blocked);
    expect(r.lines.map((l) => l["shadowWindowOk"])).toEqual([false, false]);
  });

  it("a never-imported tenant is reported with its id and exits 3", async () => {
    const r = await nightly(["nightly", "--tenants", `${t1},${T2}`], { [t1]: report(), [T2]: { refused: "not_imported" } });
    expect(r.code).toBe(SWEEP_EXIT.refused);
    expect(r.lines[1]).toEqual({ tenantId: T2, refused: "not_imported" });
  });

  it("one tenant's failure is reported, the others still run, and the exit is 1", async () => {
    const r = await nightly(["nightly", "--tenants", `${t1},${T2},${T3}`], {
      [t1]: report({ cutoverReady: false }),
      [T2]: new Error("statement timeout"),
      [T3]: report({ tenantId: T3 }),
    });
    expect(r.code).toBe(SWEEP_EXIT.failed);
    expect(r.calls).toHaveLength(3);
    expect(r.lines[1]).toEqual({ tenantId: T2, error: "statement timeout" });
  });
});

describe("nightly on a tenant that left legacy (RTV-21)", () => {
  it("says it skipped the tenant and does not fail the run", async () => {
    const lines: string[] = [];
    const asked: unknown[] = [];
    const tenant = "0a000000-0000-7000-8000-0000000021a1";
    const code = await runSweepCli(["nightly", "--tenants", tenant], {
      out: (l) => lines.push(l),
      run: async (args) => {
        asked.push(args.legacyOnly);
        return { skipped: "not_legacy", authority: "pricing" };
      },
    });
    expect(code).toBe(SWEEP_EXIT.ok);
    expect(asked).toEqual([true]);
    expect(lines).toEqual([JSON.stringify({ tenantId: tenant, skipped: "not_legacy", authority: "pricing" })]);
  });
});
