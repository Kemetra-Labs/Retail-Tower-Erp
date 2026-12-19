/**
 * RT-1485 PR-11 core — the read-only equivalence sweep CLI: argument parsing, report and exit codes.
 */
import { parseSweepArgs, runSweepCli, SWEEP_EXIT, SWEEP_USAGE } from "../../src/cli/pricing-equivalence-sweep";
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
    expect(r.lines).toContain("wire amount: 4 priced pairs checked, 1 mismatches");
    expect(r.lines).toContain("  wire_amount_mismatch: store book product p1 (legacy priced, pricing priced)");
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
    expect(r.lines).toContain("wire amount at the boundary: 4 priced pairs checked, 0 mismatches");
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
