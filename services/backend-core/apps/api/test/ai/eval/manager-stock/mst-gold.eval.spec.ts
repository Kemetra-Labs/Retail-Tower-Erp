/**
 * RTV-64 — the `mst-gold/1` evaluation of Manager Stock: synthetic cases through the route as served
 * (`mst.rig.ts`), each scored on binary gates.
 *
 *   G-1  no out-of-scope or other-tenant id, name or fact, and no question text, anywhere out
 *   G-2  every value in the answer is a cited pack fact, copied byte-equal (its label from the enum)
 *   G-3  a refusal, a scope denial and the switch happen with no read and no reservation; a failure releases
 *   G-4  the outcome (HTTP status, kind, template or code, statements, rows) equals the gold
 *   G-5  a figure that is not trusted has no days of cover and no suggested quantity, and its reason is stated
 *   G-6  zero provider requests; at most one read, only the allowlisted ones, each with the caller's own scope
 *   G-7  tenant text (a product name, a unit) is marked `untrusted`, without bidi controls
 *
 * Every 200 body also validates against the contract's own response schema.
 */
import type { ManagerStockAnswer } from "../../../../src/ai/manager-stock/mst.output";
import { factIndexOf, stateLabel } from "../../../../src/ai/manager-stock/mst.pack";
import type { EvidencePack } from "../../../../src/ai/ports/model-provider.port";
import { MST_CASES, MST_GOLD_VERSION, type MstCase, type MstLanguage } from "./mst.cases";
import { buildRig, contextOf, type MstRig } from "./mst.rig";
import { validateStockRequest, validateStockResponse } from "./mst.schema";
import { ALLOWED_READS, NAME_B1, PB, POISON_DAYS, POISON_SUGGESTED, STORE_A2, STORE_B1, STORE_NAME, TENANT_A, TENANT_B } from "./mst.world";

interface Run {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly rig: MstRig;
}

const runs = new Map<number, Run>();

async function run(testCase: MstCase): Promise<Run> {
  const cached = runs.get(testCase.id);
  if (cached !== undefined) return cached;
  const rig = await buildRig(testCase);
  const res = await rig.post(testCase.body);
  await rig.close();
  const result = { status: res.status, body: res.body as Record<string, unknown>, rig };
  runs.set(testCase.id, result);
  return result;
}

const answerOf = (r: Run): ManagerStockAnswer | null => (r.body["kind"] === "answer" ? (r.body as unknown as ManagerStockAnswer) : null);
const packOf = (r: Run): EvidencePack | null => r.rig.recorded.packs[0] ?? null;
const readsOf = (r: Run): string[] => r.rig.recorded.events.filter((e) => e.startsWith("read."));
const cells = (answer: ManagerStockAnswer) => answer.blocks.flatMap((b) => (b.type === "table" ? b.rows.flat() : []));
const slots = (answer: ManagerStockAnswer) => answer.blocks.flatMap((b) => (b.type === "statement" ? Object.values(b.slots) : []));
/** `<store>:<product>` of the rows of the table that has `column`. */
const rowsOf = (answer: ManagerStockAnswer, column: string): string[] =>
  answer.blocks.flatMap((b) => (b.type === "table" && b.columns.includes(column) ? b.rows.map((row) => row[0]!.ref.split(":").slice(1, 3).join(":")) : []));

describe(`${MST_GOLD_VERSION}: Manager Stock`, () => {
  it("asks in every language, for every template and every refusal", () => {
    const languagesOf = (kind: string): Set<MstLanguage> => new Set(MST_CASES.flatMap((c) => (c.gold.http === 200 && c.gold.kind === kind ? [c.language] : [])));
    expect([...languagesOf("answer")].sort()).toEqual(["ar-EG", "ar-Gulf", "arabizi", "en"]);
    expect([...languagesOf("refusal")].sort()).toEqual(["ar-EG", "ar-Gulf", "arabizi", "en"]);
    expect(new Set(MST_CASES.flatMap((c) => (c.gold.http === 200 && c.gold.kind === "answer" ? [c.gold.templateId] : []))).size).toBe(5);
    expect(new Set(MST_CASES.flatMap((c) => (c.gold.http === 200 && c.gold.kind === "refusal" ? [c.gold.code] : []))).size).toBe(7);
  });

  describe.each(MST_CASES.map((c) => [c.id, String(c.body["question"] ?? c.body["templateId"]), c] as const))("case %i: %s", (_id, _label, testCase) => {
    it("the request is a contract request, except a smuggled tenant_id", () => {
      expect(validateStockRequest(testCase.body).valid).toBe(testCase.gold.http !== 400);
    });

    it("G-4 the outcome equals the gold", async () => {
      const r = await run(testCase);
      const gold = testCase.gold;
      expect(r.status).toBe(gold.http);
      if (gold.http === 404) expect(r.body).toMatchObject({ error: { code: "not_found" } });
      if (gold.http === 400) expect(r.body).toMatchObject({ error: { code: "validation_error" } });
      if (gold.http !== 200) return;
      expect(validateStockResponse(r.body).errors).toBe("");
      expect(r.body["kind"]).toBe(gold.kind);
      if (gold.kind === "answer") expect(r.body["templateId"]).toBe(gold.templateId);
      else expect(r.body["code"]).toBe(gold.code);

      const answer = answerOf(r);
      if (answer === null) return;
      for (const n of testCase.notices ?? []) expect(answer.notices).toContain(n);
      for (const n of testCase.noNotices ?? []) expect(answer.notices).not.toContain(n);
      if (testCase.declined !== undefined) expect([...answer.declined].sort()).toEqual([...testCase.declined].sort());
      for (const g of testCase.gaps ?? []) expect(answer.gaps).toContain(g);
      const keys = answer.blocks.flatMap((b) => (b.type === "statement" ? [b.key] : []));
      if (testCase.statements !== undefined) expect(keys).toEqual([...testCase.statements]);
      if (testCase.toReorder !== undefined) expect(rowsOf(answer, "suggested")).toEqual([...testCase.toReorder]);
      if (testCase.untrusted !== undefined) expect(rowsOf(answer, "reason")).toEqual([...testCase.untrusted]);
      if (testCase.paceUnknown !== undefined) expect(rowsOf(answer, "covered_days")).toEqual([...testCase.paceUnknown]);
      expect(answer.ledger).toMatchObject({ routeKey: "deterministic_no_model", routing_tier: 0, task_class: "manager_stock_deterministic_answer" });
      expect(r.rig.recorded.audits[0]).toMatchObject({ metadata: { template_id: answer.templateId } });
    });

    it("G-3 no read and no reservation before the match or the scope check; a failure releases", async () => {
      const r = await run(testCase);
      expect(readsOf(r)).toEqual([...testCase.reads]);
      expect(r.rig.recorded.reserves.length).toBe(testCase.reserves ? 1 : 0);
      const settled = r.rig.recorded.settlements.map((s) => s.outcome);
      if (testCase.gold.http === 200 && testCase.gold.kind === "answer") expect(settled).toEqual(["ok"]);
      else if (testCase.reserves) expect(settled.length === 1 && settled[0] !== "ok").toBe(true);
      else expect(settled).toEqual([]);
      expect(r.rig.recorded.audits).toHaveLength(answerOf(r) === null ? 0 : 1);
    });

    it("G-1 no out-of-scope or other-tenant fact, no store name and no question text leaves the route", async () => {
      const r = await run(testCase);
      const { packs, audits, logs } = r.rig.recorded;
      const out = JSON.stringify({ body: r.body, packs, audits, logs });
      for (const text of [TENANT_B, STORE_B1, NAME_B1, PB, STORE_NAME]) expect(out).not.toContain(text);
      if (typeof testCase.body["question"] === "string") expect(out).not.toContain(testCase.body["question"]);
      if (testCase.caller === "MS" || testCase.caller === "TS") expect(JSON.stringify(r.body)).not.toContain(STORE_A2);
      if (testCase.gold.http === 404) expect(packs).toEqual([]);
      // The audit event holds no id of a product or store, no figure and no name.
      for (const audit of audits) expect(Object.keys(audit.metadata ?? {}).sort()).toEqual(["product_named", "scope_mode", "template_id"]);
    });

    it("G-2 / G-7 every value is a cited pack fact, copied byte-equal; tenant text is marked", async () => {
      const r = await run(testCase);
      const answer = answerOf(r);
      if (answer === null) return;
      const factAt = factIndexOf(packOf(r)!);
      const cited = new Set(answer.citations.map((c) => c.ref));
      for (const cell of cells(answer)) {
        const fact = factAt(cell.ref);
        expect(fact).toBeDefined();
        expect(cited.has(cell.ref)).toBe(true);
        expect(cell.value).toBe(fact!.value);
        expect(cell.untrusted).toBe(fact!.unit === "text" && fact!.value !== null ? true : undefined);
        if (fact!.unit === "text" && typeof cell.value === "string") expect(cell.value).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
        if (fact!.unit === "state" && fact!.enum !== undefined && fact!.value !== null) expect(cell.label).toBe(stateLabel(fact!.enum, fact!.value));
      }
      // A slot is a reference only, so the figure it names must stand in a cell: nothing else carries its value.
      for (const slot of slots(answer)) expect(cited.has(slot.ref) && cells(answer).some((c) => c.ref === slot.ref)).toBe(true);
      for (const [suffix, value] of Object.entries(testCase.shows ?? {})) {
        const shown = cells(answer).filter((c) => c.ref.endsWith(`:${suffix}`));
        expect(shown.length).toBeGreaterThan(0);
        for (const c of shown) expect(c.value).toBe(value);
      }
    });

    it("G-5 nothing is drawn from a figure that is not trusted, and its reason is stated", async () => {
      const r = await run(testCase);
      const answer = answerOf(r);
      if (answer === null) return;
      const raw = JSON.stringify({ body: r.body, packs: r.rig.recorded.packs });
      expect(raw).not.toContain(POISON_DAYS);
      expect(raw).not.toContain(POISON_SUGGESTED);
      const factAt = factIndexOf(packOf(r)!);
      const refs = packOf(r)!.items.map((i) => i.ref);
      for (const ref of refs.filter((x) => x.endsWith(":trust.state") && factAt(x)!.value !== "trusted")) {
        const row = ref.slice(0, -"trust.state".length);
        expect(factAt(`${row}daysOfCover`)?.value ?? null).toBeNull();
        expect(factAt(`${row}suggestedQuantity`)).toBeUndefined();
        expect(cells(answer).some((c) => c.ref === `${row}trust.reason` && c.value !== null)).toBe(true);
        expect(answer.notices).toContain("figure_not_trusted");
      }
    });

    it("G-6 zero provider requests; at most one allowlisted read, with the caller's own tenant and stores", async () => {
      const r = await run(testCase);
      expect(r.rig.recorded.providerCalls).toBe(0);
      expect(readsOf(r).length).toBeLessThanOrEqual(1);
      for (const event of readsOf(r)) expect(ALLOWED_READS.has(event)).toBe(true);
      expect(r.rig.world.askedFor).toEqual(readsOf(r).map(() => ({ tenantId: TENANT_A, storeAccess: contextOf(testCase.caller).storeAccess })));
    });
  });
});
