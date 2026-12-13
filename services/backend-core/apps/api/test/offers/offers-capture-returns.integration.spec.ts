/**
 * RT-1337 (RT-286 S4) — automatic-offer facts on captured sales and returns
 * with a clawback, against real Postgres (every migration incl. 0100/0101, the
 * NOBYPASSRLS app pool) and the real `SalesController`, `SalesService` and
 * `SaleReturnsService` (the RT-73 capture harness; only the envelope/device
 * auth is stood in for).
 *
 *   - capture: a line's `promotion` is validated (400 shape, 400 with a manual
 *     discount, 422 arithmetic: the percent against the cited version, the net
 *     invariant, quantity 1 on a reward, an unknown offer version or Pack
 *     revision), stored in `sale_line_promotions`, echoed by readSale and the
 *     history reads; the cited Pack REVISION decides eligibility, not the
 *     current offers (§19); a rule-level difference is accepted and flagged to
 *     review (OD-9), never re-priced;
 *   - returns: every golden `returns` and `returnSequences` vector of
 *     `packages/contracts/fixtures/offers/golden-vectors.json` end to end:
 *     the refund, the recorded clawback and `returnTotal`; the OD-10 refusal;
 *     since RT-1367 PR 2 the OD-11 clawback, the Hybrid give-back of S3 step 2
 *     and a returned reward line are ACCEPTED, and each accepted return is
 *     projected through the production `buildWorkItem`: the per-line
 *     `promotionClawbackAmount` / `promotionGiveBackAmount` equal the vector's
 *     `feedLines` and `refundTenders` = Σ lineAmount − Σ clawback + Σ give-back;
 *   - tenant isolation: another tenant cannot cite a tenant's offer.
 */
import "reflect-metadata";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { runWithTenantContext } from "@data-pulse-2/db";

import { buildWorkItem, type PostingWorkItem } from "../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import { OfferDefinitionSchema, normaliseDefinition, type OfferDefinition } from "../../src/offers/offers.dto";
import { SALE_OFFER_REVIEW_ACTION } from "../../src/catalog/sales/sale-promotions";
import { rebuildOfferPack } from "../../src/offers/offer-pack.rebuild";
import { clearDraft, insertOffer, insertVersion, markEnded } from "../../src/offers/offers.repository";
import {
  captureBody,
  idempKey,
  resetHarness,
  startCaptureHarness,
  stopCaptureHarness,
  STORE_A_X,
  STORE_A_Y,
  TENANT_A,
  TENANT_B,
  type HarnessHandle,
} from "../catalog/sales/capture/__capture-harness";
import { disableReturns, enableReturns, postReturn, returnBody } from "../catalog/sales/terminal/__returns-support";

const h: HarnessHandle = { harness: null, dockerSkipped: false };
const skip = (): boolean => h.dockerSkipped || !h.harness;
const ACTOR = "0a000000-0000-7000-8000-0000000000ac";

beforeAll(async () => {
  Object.assign(h, await startCaptureHarness());
  enableReturns();
}, 180_000);
afterAll(async () => {
  disableReturns();
  await stopCaptureHarness(h);
}, 60_000);
beforeEach(() => resetHarness(h));

const env = () => h.harness!.env;
const sql = <T = Record<string, any>>(text: string, values: unknown[] = []): Promise<T[]> => env().admin.query(text, values).then((r) => r.rows as T[]);

// ------------------------------------------------------------------ fixtures

let seq = 0;
const uid = (tag: string): string => {
  seq += 1;
  return `0a000000-0000-7000-8000-${tag.padEnd(4, "0").slice(0, 4)}${String(seq).padStart(8, "0")}`;
};

interface SeededOffer {
  offerId: string;
  productIds: string[];
  packRevision: number;
}

/** Products of tenant A and one live offer over them (version 1, all stores), published through the real repository and Pack rebuild. */
async function seedOffer(opts: { products: number; offer?: Partial<{ buyQuantity: number; getQuantity: number; percentOff: string; maxApplicationsPerSale: number | null }>; productIds?: string[]; tenantId?: string }): Promise<SeededOffer> {
  const tenantId = opts.tenantId ?? TENANT_A;
  const productIds = opts.productIds ?? Array.from({ length: opts.products }, () => uid("e1"));
  for (const id of productIds) {
    await env().admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, 'P', 'standard', $3, $3) ON CONFLICT DO NOTHING`,
      [id, tenantId, ACTOR],
    );
  }
  const definition: OfferDefinition = normaliseDefinition(
    OfferDefinitionSchema.parse({
      nameAr: "عرض",
      type: "buy_x_get_y_percent",
      parameters: { buyQuantity: 1, getQuantity: 1, percentOff: "40", rewardSelection: "cheapest", maxApplicationsPerSale: null, priceBasis: "resolved_store_price", ...(opts.offer ?? {}) },
      eligibility: { include: { productIds } },
      storeScope: { allStores: true },
      schedule: { timeBasis: "absolute", startsAt: "2020-01-01T00:00:00Z", endsAt: null },
    }),
  );
  const offerId = await runWithTenantContext(env().app, { tenantId, isPlatformAdmin: false }, async (client) => {
    const id = await insertOffer(client, { tenantId, definition, userId: ACTOR });
    await insertVersion(client, { tenantId, offerId: id, version: 1, definition, eligibleSetCount: productIds.length, userId: ACTOR });
    await clearDraft(client, tenantId, id);
    await rebuildOfferPack(client, tenantId);
    return id;
  });
  return { offerId, productIds, packRevision: await latestRevision(tenantId) };
}

async function latestRevision(tenantId = TENANT_A): Promise<number> {
  return Number((await sql<{ r: string }>(`SELECT max(revision)::text AS r FROM offer_pack_revisions WHERE tenant_id = $1`, [tenantId]))[0]!.r);
}

async function endOffer(offerId: string): Promise<number> {
  await runWithTenantContext(env().app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (client) => {
    await markEnded(client, TENANT_A, offerId, ACTOR);
    await rebuildOfferPack(client, TENANT_A);
  });
  return latestRevision();
}

interface Line {
  product: string | null;
  unitPrice: string;
  quantity?: string;
  lineAmount: string;
  promotion?: { offerId: string; offerVersion: number; packRevision: number; discountAmount: string } | undefined;
  discount?: Record<string, unknown> | undefined;
}

let ext = 0;
const nextExternalId = (): string => `rt1337-${String((ext += 1)).padStart(5, "0")}`;

function body(lines: Line[], over: Record<string, unknown> = {}, currencyCode = "EGP"): Record<string, unknown> {
  const total = lines.reduce((sum, l) => sum + Math.round(Number(l.lineAmount) * 100), 0) / 100;
  return captureBody({
    externalId: nextExternalId(),
    currencyCode,
    posTotal: total.toFixed(2),
    lines: lines.map((l, i) => ({
      lineName: `Line ${i + 1}`,
      unitPrice: l.unitPrice,
      currencyCode,
      quantity: l.quantity ?? "1",
      lineAmount: l.lineAmount,
      unit: "ea",
      ...(l.product === null ? {} : { tenantProductRef: l.product }),
      ...(l.promotion ? { promotion: l.promotion } : {}),
      ...(l.discount ? { discount: l.discount } : {}),
    })),
    ...over,
  });
}

const capture = (b: Record<string, unknown>, key = nextExternalId()) =>
  h.harness!.http().post("/api/pos/v1/sales").set("Idempotency-Key", idempKey(`k${key}`)).send(b);

const cite = (o: SeededOffer, discountAmount: string, over: Partial<{ offerVersion: number; packRevision: number; offerId: string }> = {}) => ({
  offerId: over.offerId ?? o.offerId,
  offerVersion: over.offerVersion ?? 1,
  packRevision: over.packRevision ?? o.packRevision,
  discountAmount,
});

const reviewRows = (saleRef: string) => sql(`SELECT * FROM audit_events WHERE action = $2 AND target_id = $1`, [saleRef, SALE_OFFER_REVIEW_ACTION]);

// -------------------------------------------------------------------- capture

describe("captureSale with an automatic-offer promotion", () => {
  it("stores the fact per line, echoes it on readSale and the history, and flags nothing for a correct E1 sale", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    const res = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "300.00", lineAmount: "300.00", promotion: cite(o, "0.00") },
        { product: o.productIds[1]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00") },
      ]),
    );
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    expect(res.body.lines.map((l: { promotion?: unknown }) => l.promotion)).toEqual([
      { offerId: o.offerId, offerVersion: 1, packRevision: o.packRevision, discountAmount: "0.0000" },
      { offerId: o.offerId, offerVersion: 1, packRevision: o.packRevision, discountAmount: "80.0000" },
    ]);
    const rows = await sql(`SELECT * FROM sale_line_promotions WHERE sale_id = $1 ORDER BY discount_amount`, [res.body.saleRef]);
    expect(rows).toHaveLength(2);
    expect(await reviewRows(res.body.saleRef)).toEqual([]);
    const read = await h.harness!.http().get(`/api/pos/v1/sales/${res.body.saleRef}`);
    expect(read.status).toBe(200);
    expect(read.body.lines[1].promotion).toMatchObject({ offerId: o.offerId, discountAmount: "80.0000" });
  });

  it("replays a same-key retry, and a changed promotion on the same provenance is a different payload (409)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    const lines: Line[] = [
      { product: o.productIds[0]!, unitPrice: "300.00", lineAmount: "300.00", promotion: cite(o, "0.00") },
      { product: o.productIds[1]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00") },
    ];
    const b = body(lines);
    const first = await capture(b, "same");
    expect(first.status).toBe(201);
    const again = await capture(b, "same");
    expect([again.status, again.headers["idempotent-replayed"], again.body.saleRef]).toEqual([201, "true", first.body.saleRef]);
    // The same provenance (externalId) with a line that no longer carries its promotion is a different payload.
    const { promotion: _dropped, ...plain } = lines[1]!;
    const different = body([lines[0]!, { ...plain, lineAmount: "200.00" }], { externalId: b["externalId"], posTotal: "500.00" });
    const conflict = await capture(different, "same2");
    expect([conflict.status, conflict.body.error?.code]).toEqual([409, "idempotency_key_conflict"]);
    expect(Number((await sql<{ n: string }>(`SELECT count(*) AS n FROM sale_line_promotions WHERE sale_id = $1`, [first.body.saleRef]))[0]!.n)).toBe(2);
  });

  it.each([
    ["a promotion with an unknown key", (o: SeededOffer) => ({ ...cite(o, "0.00"), extra: 1 })],
    ["a promotion with a bad offer id", (o: SeededOffer) => ({ ...cite(o, "0.00"), offerId: "nope" })],
    ["a promotion with a zero offerVersion", (o: SeededOffer) => cite(o, "0.00", { offerVersion: 0 })],
    ["a promotion with a negative amount", (o: SeededOffer) => cite(o, "-1.00")],
  ])("is 400 for %s", async (_label, make) => {
    if (skip()) return;
    const o = await seedOffer({ products: 1 });
    const res = await capture(body([{ product: o.productIds[0]!, unitPrice: "10.00", lineAmount: "10.00", promotion: make(o) as never }]));
    expect([res.status, res.body.error?.code]).toEqual([400, "validation_error"]);
  });

  it("is 400 when a line carries both a promotion and a manual discount (OD-5)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 1 });
    const res = await capture(
      body([
        {
          product: o.productIds[0]!,
          unitPrice: "100.00",
          lineAmount: "90.00",
          promotion: cite(o, "0.00"),
          discount: { kind: "percent", value: "10", amount: "10.00", reasonCode: "promotion", authoritySource: "cashier_approval", approverRole: "manager" },
        },
      ]),
    );
    expect([res.status, res.body.error?.code]).toEqual([400, "validation_error"]);
  });

  it.each([
    ["a discount that is not the version's percent of the unit price", (o: SeededOffer) => [{ unitPrice: "200.00", lineAmount: "121.00", promotion: cite(o, "79.00") }]],
    ["a net that breaks lineAmount = unitPrice x quantity - discount", (o: SeededOffer) => [{ unitPrice: "200.00", lineAmount: "100.00", promotion: cite(o, "80.00") }]],
    ["a reward line with a quantity above one", (o: SeededOffer) => [{ unitPrice: "200.00", quantity: "2", lineAmount: "320.00", promotion: cite(o, "80.00") }]],
    ["a discount above the line gross", (o: SeededOffer) => [{ unitPrice: "10.00", lineAmount: "0.00", promotion: cite(o, "11.00") }]],
    ["an offer version that does not exist", (o: SeededOffer) => [{ unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00", { offerVersion: 9 }) }]],
    ["a Pack revision that does not exist", (o: SeededOffer) => [{ unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00", { packRevision: 99999 }) }]],
    ["an offer of no tenant", (o: SeededOffer) => [{ unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00", { offerId: "0a000000-0000-7000-8000-00000000dead" }) }]],
  ])("is 422 sale_line_pricing_invalid for %s, and records nothing", async (_label, lines) => {
    if (skip()) return;
    const o = await seedOffer({ products: 1 });
    const before = Number((await sql<{ n: string }>(`SELECT count(*) AS n FROM sale_line_promotions`))[0]!.n);
    const res = await capture(body(lines(o).map((l) => ({ ...l, product: o.productIds[0]! }))));
    expect([res.status, res.body.error?.code]).toEqual([422, "sale_line_pricing_invalid"]);
    expect(Number((await sql<{ n: string }>(`SELECT count(*) AS n FROM sale_line_promotions`))[0]!.n)).toBe(before);
  });

  it("another tenant cannot cite this tenant's offer (RLS: the version does not exist for it)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 1 });
    h.harness!.contextGuard.tenantId = TENANT_B;
    h.harness!.contextGuard.storeId = "0b000000-0000-7000-8000-00000000b5b1";
    const res = await capture(body([{ product: o.productIds[0]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00") }]));
    expect([res.status, res.body.error?.code]).toEqual([422, "sale_line_pricing_invalid"]);
  });

  it("judges the sale against the CITED Pack revision, not the current offers: an ended offer's earlier sale is clean, a later revision's is flagged (OD-9, §19)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    const lines = (rev: number): Line[] => [
      { product: o.productIds[0]!, unitPrice: "300.00", lineAmount: "300.00", promotion: cite(o, "0.00", { packRevision: rev }) },
      { product: o.productIds[1]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00", { packRevision: rev }) },
    ];
    const endedRevision = await endOffer(o.offerId);
    const old = await capture(body(lines(o.packRevision)));
    expect(old.status).toBe(201);
    expect(await reviewRows(old.body.saleRef)).toEqual([]);
    // Citing the revision at which the offer had left the Pack: accepted, flagged for review, never re-priced.
    const late = await capture(body(lines(endedRevision)));
    expect(late.status).toBe(201);
    const flags = await reviewRows(late.body.saleRef);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.metadata.findings[0]).toMatchObject({ offerId: o.offerId, packRevision: endedRevision, reasons: expect.arrayContaining(["cited_product_not_in_eligible_set"]) });
    expect(late.body.lines[1].lineAmount).toBe("120.0000");
  });

  it("flags a rule-level difference and keeps the till's facts: the discount went to the wrong unit (OD-9)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 3 });
    // Eligible 100, 80, 60: one application, the reward is the 60 (24.00). The till discounted the 80 (32.00).
    const res = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "100.00", lineAmount: "100.00", promotion: cite(o, "0.00") },
        { product: o.productIds[1]!, unitPrice: "80.00", lineAmount: "48.00", promotion: cite(o, "32.00") },
        { product: o.productIds[2]!, unitPrice: "60.00", lineAmount: "60.00", promotion: cite(o, "0.00") },
      ]),
    );
    expect(res.status).toBe(201);
    const flags = await reviewRows(res.body.saleRef);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.metadata.findings).toEqual([
      expect.objectContaining({ recordedDiscount: "32.00", expectedDiscount: "24.00", reasons: ["discount_differs_from_server_evaluation"] }),
    ]);
    expect(flags[0]).toMatchObject({ tenant_id: TENANT_A, store_id: STORE_A_X, target_type: "sale" });
    // Never re-priced: the stored line is what the till sent.
    expect((await sql(`SELECT line_amount::text AS a FROM sale_lines WHERE sale_id = $1 ORDER BY line_seq`, [res.body.saleRef])).map((r) => r["a"])).toEqual(["100.0000", "48.0000", "60.0000"]);
  });

  it("flags a wrong reward allocation even when the total discount matches (OD-9)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 4 });
    // 1+1 at 40%, unit prices 100, 90, 80, 10: the server rewards the 80 (32.00) and the 10 (4.00) = 36.00.
    // The till put all 36.00 on the 90 line: same total, different units.
    const res = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "100.00", lineAmount: "100.00", promotion: cite(o, "0.00") },
        { product: o.productIds[1]!, unitPrice: "90.00", lineAmount: "54.00", promotion: cite(o, "36.00") },
        { product: o.productIds[2]!, unitPrice: "80.00", lineAmount: "80.00", promotion: cite(o, "0.00") },
        { product: o.productIds[3]!, unitPrice: "10.00", lineAmount: "10.00", promotion: cite(o, "0.00") },
      ]),
    );
    expect(res.status).toBe(201);
    const flags = await reviewRows(res.body.saleRef);
    expect(flags[0]!.metadata.findings[0]).toMatchObject({ recordedDiscount: "36.00", expectedDiscount: "36.00", reasons: ["discount_differs_from_server_evaluation"] });
  });

  it("flags a cited product outside the eligible set, and one with no product reference", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 1 });
    const other = await seedOffer({ products: 1 });
    const res = await capture(
      body([
        { product: other.productIds[0]!, unitPrice: "100.00", lineAmount: "100.00", promotion: cite(o, "0.00") },
        { product: null, unitPrice: "50.00", lineAmount: "50.00", promotion: cite(o, "0.00") },
      ]),
    );
    expect(res.status).toBe(201);
    expect((await reviewRows(res.body.saleRef))[0]!.metadata.findings[0].reasons).toContain("cited_product_not_in_eligible_set");
  });

  it("flags a counted participant the till did not cite (its later return would settle without the offer)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    // 1+1 at 40%: A 100.00 (not cited) and B 60.00 (the reward, 24.00, cited). The totals agree, the citation is incomplete.
    const res = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "100.00", lineAmount: "100.00" },
        { product: o.productIds[1]!, unitPrice: "60.00", lineAmount: "36.00", promotion: cite(o, "24.00") },
      ]),
    );
    expect(res.status).toBe(201);
    const flags = await reviewRows(res.body.saleRef);
    expect(flags[0]!.metadata.findings[0].reasons).toEqual(["participant_not_cited"]);
  });

  it("is 422 sale_line_pricing_invalid, not a crash, for a quantity no evaluation may expand, and records nothing", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    const res = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "1.00", quantity: "30000000", lineAmount: "30000000.00" },
        { product: o.productIds[1]!, unitPrice: "1.00", lineAmount: "0.60", promotion: cite(o, "0.40") },
      ]),
    );
    expect([res.status, res.body.error?.code]).toEqual([422, "sale_line_pricing_invalid"]);
  });

  it("compares product references case-insensitively: an upper-case tenantProductRef of an eligible product is not flagged", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    const res = await capture(
      body([
        { product: o.productIds[0]!.toUpperCase(), unitPrice: "100.00", lineAmount: "100.00", promotion: cite(o, "0.00") },
        { product: o.productIds[1]!.toUpperCase(), unitPrice: "60.00", lineAmount: "36.00", promotion: cite(o, "24.00") },
      ]),
    );
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    expect(await reviewRows(res.body.saleRef)).toEqual([]);
  });

  it("bounds the evaluation work of the whole request, not only of one citation", async () => {
    if (skip()) return;
    const first = await seedOffer({ products: 2 });
    await seedOffer({ products: 1 }); // a later Pack revision that still holds the first offer's rows
    const later = await latestRevision();
    expect(later).toBeGreaterThan(first.packRevision);
    // The same offer cited at two Pack revisions is two evaluations of the whole cart: 2 x 80,000 units.
    const res = await capture(
      body([
        { product: first.productIds[0]!, unitPrice: "1.00", quantity: "40000", lineAmount: "40000.00", promotion: cite(first, "0.00") },
        { product: first.productIds[1]!, unitPrice: "1.00", quantity: "40000", lineAmount: "40000.00", promotion: cite(first, "0.00", { packRevision: later }) },
      ]),
    );
    expect([res.status, res.body.error?.code]).toEqual([422, "sale_line_pricing_invalid"]);
  });

  it("a sale without any promotion is captured exactly as before (no offer query needed, no fact, no flag)", async () => {
    if (skip()) return;
    const res = await capture(captureBody({ externalId: nextExternalId() }));
    expect(res.status).toBe(201);
    expect(res.body.lines.every((l: { promotion?: unknown }) => l.promotion === undefined)).toBe(true);
  });

  it("the fact table is append-only for every role", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 1 });
    const res = await capture(body([{ product: o.productIds[0]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00") }]));
    expect(res.status).toBe(201);
    await expect(env().admin.query(`UPDATE sale_line_promotions SET discount_amount = 0 WHERE sale_id = $1`, [res.body.saleRef])).rejects.toThrow(/append-only/);
    await expect(env().admin.query(`DELETE FROM sale_line_promotions WHERE sale_id = $1`, [res.body.saleRef])).rejects.toThrow(/append-only/);
  });
});

// -------------------------------------------------------------------- returns

interface VectorSaleLine { saleLineRef: string; productId: string; unitPrice: string; quantity: string; lineAmount: string; promotion: { discountAmount: string } | null }
interface FeedLine { saleLineRef: string; promotionClawbackAmount?: string; promotionGiveBackAmount?: string }
interface StepExpected { refund: string; clawback: string | null; giveBack: string; outcome: string; feedLines?: FeedLine[] }
interface ReturnCase {
  id: string;
  offer: { buyQuantity: number; getQuantity: number; percentOff: string; maxApplicationsPerSale: number | null };
  saleLines: VectorSaleLine[];
  steps: Array<{ returned: Array<{ saleLineRef: string; quantity: string }>; expected: StepExpected }>;
}
const FILE = resolve(__dirname, "..", "..", "..", "..", "packages", "contracts", "fixtures", "offers", "golden-vectors.json");
const vectors = JSON.parse(readFileSync(FILE, "utf8")) as {
  returns: Array<Omit<ReturnCase, "steps"> & { returned: ReturnCase["steps"][number]["returned"]; expected: StepExpected }>;
  returnSequences: ReturnCase[];
};
const CASES: ReturnCase[] = [
  ...vectors.returns.map((v) => ({ id: v.id, offer: v.offer, saleLines: v.saleLines, steps: [{ returned: v.returned, expected: v.expected }] })),
  ...vectors.returnSequences,
];

/** Exact decimal text at any scale up to 4 → an integer count of 0.0001 (the feed and column scale). */
const units4 = (text: string | undefined): number => Math.round(Number(text ?? "0") * 10_000);

/** Confirmed ERPNext item maps for the offer's products, so the return projects as a feed work item (RT-73). */
async function mapForPosting(productIds: ReadonlyArray<string>): Promise<void> {
  for (const [i, id] of productIds.entries()) {
    await env().admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'confirmed', 'manual', $4, now()) ON CONFLICT DO NOTHING`,
      [TENANT_A, id, `ERP-RT1367-${id.slice(-8)}-${i}`, ACTOR],
    );
  }
}

/** The return's `reversal` work item, built by the production projection the feed serves. */
async function projectReturn(saleRef: string, returnRef: string): Promise<PostingWorkItem> {
  const item = await runWithTenantContext(env().app, { tenantId: TENANT_A, isPlatformAdmin: false }, (client) =>
    buildWorkItem(client, {
      id: "01900000-0000-7000-8000-000000001367",
      kind: "reversal",
      saleId: saleRef,
      sourceRefId: returnRef,
      sourceSystem: "pos-1",
      externalId: `rt1367-${returnRef.slice(-8)}`,
      payloadHash: "b".repeat(64),
      sequence: "1",
    }),
  );
  expect(item).not.toBeNull();
  return item!;
}

/**
 * The feed carries the vector's per-line split (`feedLines`, lines not listed carry none) and the refund tenders sum
 * to Σ lineAmount − Σ clawback + Σ give-back = the refund (posting-feed.yaml 1.13.0-draft).
 */
function expectFeedShares(item: PostingWorkItem, expected: ReadonlyArray<FeedLine>, lineRefOf: (vectorRef: string) => string, refund: string): void {
  const lines = item.reversalOf!.returnLines!;
  const actual = lines.map((l) => [l.lineRef, units4(l.promotionClawbackAmount), units4(l.promotionGiveBackAmount)]);
  const wanted = new Map(expected.map((f) => [lineRefOf(f.saleLineRef), [units4(f.promotionClawbackAmount), units4(f.promotionGiveBackAmount)]] as const));
  // Every expected share has its return line: a projection that dropped a line would otherwise pass unchecked.
  expect(lines.map((l) => l.lineRef)).toEqual(expect.arrayContaining([...wanted.keys()]));
  expect(actual).toEqual(lines.map((l) => [l.lineRef, ...(wanted.get(l.lineRef) ?? [0, 0])]));
  // A zero share is omitted, never written as "0.0000".
  for (const l of lines) {
    expect(l.promotionClawbackAmount === undefined || units4(l.promotionClawbackAmount) > 0).toBe(true);
    expect(l.promotionGiveBackAmount === undefined || units4(l.promotionGiveBackAmount) > 0).toBe(true);
  }
  const formula = lines.reduce((s, l) => s + units4(l.lineAmount) - units4(l.promotionClawbackAmount) + units4(l.promotionGiveBackAmount), 0);
  const tenders = item.reversalOf!.refundTenders!.reduce((s, t) => s + units4(t.amount), 0);
  expect([formula, tenders]).toEqual([units4(refund), units4(refund)]);
}

describe("recordReturn with a clawback — the golden return vectors end to end", () => {
  it.each(CASES.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    if (skip()) return;
    const o = await seedOffer({ products: c.saleLines.length, offer: c.offer });
    await mapForPosting(o.productIds);
    const byVectorRef = new Map<string, number>();
    const captureRes = await capture(
      body(
        c.saleLines.map((l, i) => {
          byVectorRef.set(l.saleLineRef, i);
          return {
            product: o.productIds[i]!,
            unitPrice: l.unitPrice,
            quantity: l.quantity,
            lineAmount: l.lineAmount,
            ...(l.promotion ? { promotion: cite(o, l.promotion.discountAmount) } : {}),
          };
        }),
      ),
    );
    expect([captureRes.status, captureRes.body.error]).toEqual([201, undefined]);
    // A sale that matches the server's evaluation is never flagged.
    expect(await reviewRows(captureRes.body.saleRef)).toEqual([]);
    const lineRefs: string[] = captureRes.body.lines.map((l: { lineRef: string }) => l.lineRef);

    for (const [stepIndex, step] of c.steps.entries()) {
      const lines = step.returned.map((r) => ({ lineRef: lineRefs[byVectorRef.get(r.saleLineRef)!]!, quantity: r.quantity }));
      const key = `${c.id}-${stepIndex}`;
      const refund = step.expected.refund;
      if (step.expected.outcome === "promotion_clawback_exceeds_refund") {
        const res = await postReturn(h, captureRes.body.saleRef, returnBody(`rt1337-ret-${key}`, lines, "0.00"), idempKey(key));
        expect([res.status, res.body.error?.code]).toEqual([422, "promotion_clawback_exceeds_refund"]);
        expect(await sql(`SELECT 1 FROM sale_returns WHERE external_id = $1`, [`rt1337-ret-${key}`])).toEqual([]);
        continue;
      }
      // RT-1367 PR 2: a clawback, a Hybrid give-back (S3 step 2) and a returned reward line are all recorded now (the
      // vector's `outcome` label keeps the RT-1335 wording; the POS golden test reads the same file).
      const res = await postReturn(h, captureRes.body.saleRef, returnBody(`rt1337-ret-${key}`, lines, refund), idempKey(key));
      expect([res.status, res.body.error]).toEqual([201, undefined]);
      expect(units4(res.body.returnTotal)).toBe(units4(refund));
      const clawback = step.expected.clawback;
      if (clawback !== null && units4(clawback) > 0) {
        expect(res.body.promotionClawbacks.map((p: { offerId: string; offerVersion: number; amount: string }) => [p.offerId, p.offerVersion, units4(p.amount)])).toEqual([
          [o.offerId, 1, units4(clawback)],
        ]);
      } else {
        expect(res.body.promotionClawbacks).toBeUndefined();
      }
      const item = await projectReturn(captureRes.body.saleRef, res.body.returnRef);
      expectFeedShares(item, step.expected.feedLines ?? [], (vectorRef) => lineRefs[byVectorRef.get(vectorRef)!]!, refund);
      // Re-projection from the same stored rows is byte-identical (the feed re-pulls).
      expect(await projectReturn(captureRes.body.saleRef, res.body.returnRef)).toEqual(item);
      // A replay answers the stored return, clawbacks included.
      const replay = await postReturn(h, captureRes.body.saleRef, returnBody(`rt1337-ret-${key}`, lines, refund), idempKey(key));
      expect([replay.status, replay.headers["idempotent-replayed"]]).toEqual([201, "true"]);
      expect(replay.body).toEqual(res.body);
    }
  });

  it("records a return with a clawback, stores the clawback row and projects it on the trigger line (E1, option A)", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    await mapForPosting(o.productIds);
    const cap = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "300.00", lineAmount: "300.00", promotion: cite(o, "0.00") },
        { product: o.productIds[1]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00") },
      ]),
    );
    // E1: returning the 300.00 trigger takes the 80.00 discount back (clawback 80.00, refund 220.00).
    const trigger = cap.body.lines[0].lineRef as string;
    const res = await postReturn(h, cap.body.saleRef, returnBody("rt1337-ret-rows", [{ lineRef: trigger, quantity: "1" }], "220.00"), idempKey("rows"));
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    expect(units4(res.body.returnTotal)).toBe(units4("220.00"));
    const rows = await sql<{ amount: string }>(`SELECT amount::text AS amount FROM sale_return_promotion_clawbacks WHERE return_id = $1`, [res.body.returnRef]);
    expect(rows.map((r) => units4(r.amount))).toEqual([units4("80.00")]);
    const item = await projectReturn(cap.body.saleRef, res.body.returnRef);
    expectFeedShares(item, [{ saleLineRef: "trigger", promotionClawbackAmount: "80.00" }], () => trigger, "220.00");
  });

  it("records the return of a reward line at its net with no clawback, and projects no promotion field", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 2 });
    await mapForPosting(o.productIds);
    const cap = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "300.00", lineAmount: "300.00", promotion: cite(o, "0.00") },
        { product: o.productIds[1]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00") },
      ]),
    );
    // The reward line comes back at its net (unitPrice x quantity > lineAmount); the Connector posts it as a visible
    // discount (RT-1340 F3), so nothing is taken back and neither feed field is present.
    const res = await postReturn(h, cap.body.saleRef, returnBody("rt1337-ret-reward", [{ lineRef: cap.body.lines[1].lineRef, quantity: "1" }], "120.00"), idempKey("reward"));
    expect([res.status, res.body.error, res.body.promotionClawbacks]).toEqual([201, undefined, undefined]);
    const item = await projectReturn(cap.body.saleRef, res.body.returnRef);
    expectFeedShares(item, [], (r) => r, "120.00");
  });

  it("accepts the return of a non-reward promoted line that changes no discount, as an ordinary return", async () => {
    if (skip()) return;
    const o = await seedOffer({ products: 3 });
    // 300 (trigger), 200 (reward, 80.00), 100 (a participant left over, cited at 0.00): returning the 100 keeps the same reward.
    const cap = await capture(
      body([
        { product: o.productIds[0]!, unitPrice: "300.00", lineAmount: "300.00", promotion: cite(o, "0.00") },
        { product: o.productIds[1]!, unitPrice: "200.00", lineAmount: "120.00", promotion: cite(o, "80.00") },
        { product: o.productIds[2]!, unitPrice: "100.00", lineAmount: "100.00", promotion: cite(o, "0.00") },
      ]),
    );
    expect(cap.status).toBe(201);
    const res = await postReturn(h, cap.body.saleRef, returnBody("rt1337-ret-leftover", [{ lineRef: cap.body.lines[2].lineRef, quantity: "1" }], "100.00"), idempKey("leftover"));
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    expect(res.body.promotionClawbacks).toBeUndefined();
    expect(Number(res.body.returnTotal)).toBe(100);
  });

  it("a sale with no offer returns exactly as before", async () => {
    if (skip()) return;
    const cap = await capture(captureBody({ externalId: nextExternalId(), posTotal: "12.5000" }));
    const line = cap.body.lines[0];
    const ret = await postReturn(h, cap.body.saleRef, returnBody("rt1337-ret-plain", [{ lineRef: line.lineRef, quantity: "1" }], "5.00"), idempKey("plain"));
    expect([ret.status, ret.body.returnTotal, ret.body.promotionClawbacks]).toEqual([201, "5.0000", undefined]);
  });
});
void STORE_A_Y;
