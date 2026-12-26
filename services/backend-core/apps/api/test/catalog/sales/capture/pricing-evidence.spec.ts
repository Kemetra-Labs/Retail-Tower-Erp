/**
 * pricing-evidence.spec.ts — RTV-20 B5 (spec 043 §9.1; sales.yaml 1.33.0-draft `pricingCapture` and
 * `pricingContext`, migration 0198), against a real RLS-forced Postgres. The evidence is stored as sent with
 * the first capture, is never part of the payload hash, and never refuses a well-formed sale.
 */
import {
  startCaptureHarness,
  stopCaptureHarness,
  resetHarness,
  captureBody,
  idempKey,
  type HarnessHandle,
} from "./__capture-harness";
import { saleFactsDigest } from "../../../../src/sales/quarantine/quarantine-facts";

const h: HarnessHandle = { harness: null, dockerSkipped: false };

beforeAll(async () => {
  Object.assign(h, await startCaptureHarness());
}, 180_000);
afterAll(async () => {
  await stopCaptureHarness(h);
}, 60_000);
beforeEach(() => resetHarness(h));

const skip = (): boolean => h.dockerSkipped || !h.harness;

// Breaks the contract's cross-field rules on purpose: stored as sent, never refused.
const CAPTURE = {
  pricedAt: "2026-11-01T07:02:11Z",
  timeBasisEpoch: 3,
  stale: true,
  clockState: "unverified",
  untrustedEpisode: null,
  pricedAtUpper: "2026-11-01T07:00:00Z",
};
const CONTEXT = {
  appliedRevision: 418,
  stale: true,
  clockState: "unverified",
  offlineMode: "allow_cached",
  lastPricingCheckAt: null,
};

function sale(externalId: string, capture: unknown, context: unknown): Record<string, unknown> {
  const base = captureBody({ externalId });
  const lines = (base["lines"] as Array<Record<string, unknown>>).map((line, i) =>
    i === 1 && capture !== undefined ? { ...line, pricingCapture: capture } : line,
  );
  return { ...base, lines, ...(context === undefined ? {} : { pricingContext: context }) };
}

function post(body: Record<string, unknown>, key: string) {
  return h.harness!.http().post("/api/pos/v1/sales").set("Idempotency-Key", idempKey(key)).send(body);
}

async function stored(externalId: string) {
  const lines = await h.harness!.env.admin.query(
    `SELECT l.line_seq, c.priced_at, c.priced_at_upper, c.time_basis_epoch::int AS epoch, c.stale, c.clock_state,
            c.untrusted_episode
       FROM sale_line_pricing_capture c
       JOIN sale_lines l ON l.id = c.sale_line_id
       JOIN sales s ON s.id = c.sale_id
      WHERE s.external_id = $1 ORDER BY l.line_seq`,
    [externalId],
  );
  const context = await h.harness!.env.admin.query(
    `SELECT c.applied_revision::int AS revision, c.stale, c.clock_state, c.offline_mode, c.last_pricing_check_at
       FROM sale_pricing_context c JOIN sales s ON s.id = c.sale_id WHERE s.external_id = $1`,
    [externalId],
  );
  return { lines: lines.rows, context: context.rows };
}

describe("RTV-20 B5 — capture stores the till's pricing evidence", () => {
  it("stores the line evidence on its line and the sale's context, without echoing either", async () => {
    if (skip()) return;
    const res = await post(sale("spe-full", CAPTURE, CONTEXT), "spefull");
    expect(res.status).toBe(201);
    expect(JSON.stringify(res.body)).not.toMatch(/pricingCapture|pricingContext/);
    expect(await stored("spe-full")).toEqual({
      lines: [
        {
          line_seq: 2,
          priced_at: new Date(CAPTURE.pricedAt),
          priced_at_upper: new Date(CAPTURE.pricedAtUpper),
          epoch: 3,
          stale: true,
          clock_state: "unverified",
          untrusted_episode: null,
        },
      ],
      context: [{ revision: 418, stale: true, clock_state: "unverified", offline_mode: "allow_cached", last_pricing_check_at: null }],
    });
  });

  it("is not part of the sale: a replay with other evidence is the same sale, and the first values stay", async () => {
    if (skip()) return;
    expect((await post(sale("spe-replay", CAPTURE, CONTEXT), "spereplay1")).status).toBe(201);
    const again = await post(sale("spe-replay", { ...CAPTURE, timeBasisEpoch: 9 }, undefined), "spereplay2");
    expect(again.status).toBe(200);
    const kept = await stored("spe-replay");
    expect([kept.lines[0].epoch, kept.context.length]).toEqual([3, 1]);
    expect(saleFactsDigest(sale("spe-replay", CAPTURE, CONTEXT))).toBe(saleFactsDigest(sale("spe-replay", undefined, undefined)));
  });

  it("a sale without evidence stores nothing, and malformed evidence is a 400", async () => {
    if (skip()) return;
    expect((await post(sale("spe-none", undefined, undefined), "spenone")).status).toBe(201);
    expect(await stored("spe-none")).toEqual({ lines: [], context: [] });
    for (const [name, capture, context] of [
      ["clock", { ...CAPTURE, clockState: "wrong" }, undefined],
      ["year", { ...CAPTURE, pricedAt: "0000-01-01T00:00:00Z" }, undefined],
      ["extra", undefined, { ...CONTEXT, extra: 1 }],
    ] as const) {
      expect((await post(sale(`spe-bad-${name}`, capture, context), `spebad${name}`)).status).toBe(400);
    }
  });

  it("accepts every value the contract allows: zero epoch, offset instants, no applied revision, a last check", async () => {
    if (skip()) return;
    const capture = { ...CAPTURE, timeBasisEpoch: 0, clockState: "suspect", untrustedEpisode: 1, pricedAt: "2026-11-01T10:02:11+03:00" };
    const context = { ...CONTEXT, appliedRevision: null, offlineMode: "online_only", lastPricingCheckAt: "2026-11-01T09:00:00+02:00" };
    expect((await post(sale("spe-edges", capture, context), "speedges")).status).toBe(201);
    const kept = await stored("spe-edges");
    expect(kept.lines[0]).toMatchObject({ epoch: 0, priced_at: new Date("2026-11-01T07:02:11Z"), untrusted_episode: "1" });
    expect(kept.context[0]).toMatchObject({ revision: null, last_pricing_check_at: new Date("2026-11-01T07:00:00Z") });
  });

  it("the rows cannot be changed or removed", async () => {
    if (skip()) return;
    expect((await post(sale("spe-frozen", CAPTURE, CONTEXT), "spefrozen")).status).toBe(201);
    for (const statement of [
      "UPDATE sale_line_pricing_capture SET stale = false",
      "DELETE FROM sale_pricing_context",
      "TRUNCATE sale_line_pricing_capture",
    ]) {
      await expect(h.harness!.env.admin.query(statement)).rejects.toThrow(/append-only/);
    }
  });
});
