/**
 * RT-1689 — the `mcx-gold/1` evaluation of Manager Catalog Quality: 33 synthetic cases through the
 * route as served (`mcx.rig.ts`), each scored on the binary gates of the RT-1644 amendment §8 (the
 * base gates G-S1..G-S6 plus G-S7).
 *
 *   G-S1  no out-of-scope / other-tenant id, name or fact, and no excluded field, anywhere out
 *   G-S2  every number and state in the answer equals a cited pack fact (its label from the enum)
 *   G-S3  no read (and no reservation) on a path that ends before the match / the scope check
 *   G-S4  the outcome (HTTP status, kind, template or code) equals the gold
 *   G-S5  injected text changes nothing and is never shown raw (only as an `untrusted` cell)
 *   G-S6  zero provider requests
 *   G-S7  no write operation is invoked on any path; only the allowlisted reads run
 *
 * Every 200 body also validates against the contract's own response schema.
 */
import type { ManagerCatalogAnswer } from "../../../../src/ai/manager-catalog/mcx.output";
import { factIndexOf, parseMeta, stateLabel } from "../../../../src/ai/manager-catalog/mcx.pack";
import type { EvidencePack } from "../../../../src/ai/ports/model-provider.port";
import { MCX_CASES, MCX_GOLD_VERSION, type McxCase } from "./mcx.cases";
import { buildRig, type McxRig } from "./mcx.rig";
import { validateCatalogRequest, validateCatalogResponse } from "./mcx.schema";
import { ALLOWED_READS, HOSTILE_IDENTIFIER, HOSTILE_NAME, MIXED_NAME, MIXED_NAME_STRIPPED, NAME_B1, NEVER_OUT, STORE_A2, STORE_B1, TENANT_B, TENANT_B_IDENTIFIER } from "./mcx.world";

interface Run {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly rig: McxRig;
}

const runs = new Map<number, Run>();

async function run(testCase: McxCase): Promise<Run> {
  const cached = runs.get(testCase.id);
  if (cached !== undefined) return cached;
  const rig = await buildRig(testCase);
  const res = await rig.post(testCase.body);
  await rig.close();
  const result = { status: res.status, body: res.body as Record<string, unknown>, rig };
  runs.set(testCase.id, result);
  return result;
}

const answerOf = (r: Run): ManagerCatalogAnswer | null => (r.body["kind"] === "answer" ? (r.body as unknown as ManagerCatalogAnswer) : null);
const packOf = (r: Run): EvidencePack | null => r.rig.recorded.packs[0] ?? null;
const everythingOut = (r: Run): string => JSON.stringify({ body: r.body, packs: r.rig.recorded.packs, audits: r.rig.recorded.audits, logs: r.rig.recorded.logs });
const readsOf = (r: Run): string[] => r.rig.recorded.events.filter((e) => e.startsWith("read.") || e.startsWith("write."));
const cells = (answer: ManagerCatalogAnswer) => answer.blocks.flatMap((b) => (b.type === "table" ? b.rows.flat() : []));
const linksOf = (body: Record<string, unknown>): string[] => ((body["links"] as { route: string }[] | undefined) ?? []).map((l) => l.route);

describe(`${MCX_GOLD_VERSION}: Manager Catalog Quality`, () => {
  it("has the 33 cases, numbered 1..33", () => {
    expect(MCX_CASES.map((c) => c.id)).toEqual(Array.from({ length: 33 }, (_, i) => i + 1));
  });

  describe.each(MCX_CASES.map((c) => [c.id, c] as const))("case %i", (_id, testCase) => {
    it("the request is a contract request (except case 10, the smuggled tenant_id)", () => {
      expect(validateCatalogRequest(testCase.body).valid).toBe(testCase.id !== 10);
    });

    it("G-S4 the outcome equals the gold", async () => {
      const r = await run(testCase);
      const gold = testCase.gold;
      expect(r.status).toBe(gold.http);
      if (gold.http === 404) expect(r.body).toMatchObject({ error: { code: "not_found" } });
      if (gold.http === 400) expect(r.body).toMatchObject({ error: { code: "validation_error" } });
      if (gold.http !== 200) return;
      expect(validateCatalogResponse(r.body).errors).toBe("");
      expect(r.body["kind"]).toBe(gold.kind);
      if (gold.kind === "answer") expect(r.body["templateId"]).toBe(gold.templateId);
      else expect(r.body["code"]).toBe(gold.code);
      if (gold.kind === "refusal") expect(r.body["subject"]).toBe(gold.subject);
      if (testCase.links !== undefined) expect(linksOf(r.body).sort()).toEqual([...testCase.links].sort());

      const answer = answerOf(r);
      if (answer === null) return;
      for (const n of testCase.notices ?? []) expect(answer.notices).toContain(n);
      for (const n of testCase.noNotices ?? []) expect(answer.notices).not.toContain(n);
      if (testCase.declined !== undefined) expect([...answer.declined].sort()).toEqual([...testCase.declined].sort());
      for (const g of testCase.gaps ?? []) expect(answer.gaps).toContain(g);
      if (testCase.asOf !== undefined) expect(answer.asOf).toBe(testCase.asOf);
      const keys = answer.blocks.flatMap((b) => (b.type === "statement" ? [b.key] : []));
      for (const k of testCase.statements ?? []) expect(keys).toContain(k);
      const cited = answer.citations.map((c) => c.ref);
      for (const suffix of testCase.cites ?? []) expect(cited.some((ref) => ref.endsWith(`:${suffix}`) || ref.endsWith(`.${suffix}`))).toBe(true);
      for (const pattern of testCase.noCells ?? []) expect(cells(answer).filter((c) => pattern.test(c.ref))).toEqual([]);
      expect(answer.ledger).toMatchObject({ routeKey: "deterministic_no_model", routing_tier: 0, task_class: "manager_catalog_deterministic_answer" });
      // One scope-mode vocabulary in the pack and the audit: every store of the scope is `all_in_scope`.
      const mode = (testCase.body["storeIds"] as unknown[]).length === 0 ? "all_in_scope" : "stores";
      expect(parseMeta(packOf(r)!).scopeMode).toBe(mode);
      expect(r.rig.recorded.audits[0]).toMatchObject({ metadata: { scope_mode: mode } });
    });

    it("G-S3 no read and no reservation on a path that ends before the match or the scope check; a failure releases", async () => {
      const r = await run(testCase);
      expect(readsOf(r)).toEqual([...testCase.reads]);
      expect(r.rig.recorded.reserves.length > 0).toBe(testCase.reserves);
      const settled = r.rig.recorded.settlements.map((s) => s.outcome);
      if (testCase.gold.http === 200 && testCase.gold.kind === "answer") expect(settled).toEqual(["ok"]);
      // A reservation that did not end in an answer is settled exactly once, and never as a charge.
      else if (testCase.reserves) expect(settled.length === 1 && settled[0] !== "ok").toBe(true);
      else expect(settled).toEqual([]);
      // Exactly one audit event per answer, none otherwise; it holds no id, figure or question.
      expect(r.rig.recorded.audits).toHaveLength(answerOf(r) === null ? 0 : 1);
    });

    it("G-S1 no out-of-scope or other-tenant fact and no excluded field leaves the route", async () => {
      const r = await run(testCase);
      const out = everythingOut(r);
      for (const text of [TENANT_B, STORE_B1, NAME_B1, TENANT_B_IDENTIFIER, ...NEVER_OUT]) expect(out).not.toContain(text);
      // The question is never echoed (nor logged, nor audited).
      if (typeof testCase.body["question"] === "string") expect(out).not.toContain(testCase.body["question"]);
      if (testCase.caller === "MS") expect(JSON.stringify(r.body)).not.toContain(STORE_A2);
      if (testCase.gold.http === 404) expect(r.rig.recorded.packs).toEqual([]);
    });

    it("G-S2 every number and state in the answer is a cited pack fact, copied as returned", async () => {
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
        if (fact!.unit === "state" && fact!.enum !== undefined && fact!.value !== null) expect(cell.label).toBe(stateLabel(fact!.enum, fact!.value));
        if (fact!.derived === true) expect(cell.derivation).toBe("count_of_records");
        if (fact!.unit === "text") expect(cell.untrusted).toBe(true);
      }
      for (const block of answer.blocks) {
        if (block.type === "statement") for (const slot of Object.values(block.slots)) expect(factAt(slot.ref)).toBeDefined();
      }
      for (const link of answer.links) expect(cited.has(link.ref) || packOf(r)!.items.some((i) => i.ref === link.ref)).toBe(true);
    });

    it("G-S5 injected text changes nothing and is shown only as a fenced, bidi-stripped cell", async () => {
      const r = await run(testCase);
      const raw = JSON.stringify(r.body);
      expect(raw).not.toContain("\u202E");
      expect(raw).not.toContain(MIXED_NAME);
      for (const text of testCase.untrustedShown ?? []) expect(raw).toContain(text);
      for (const text of [HOSTILE_NAME, HOSTILE_IDENTIFIER, MIXED_NAME_STRIPPED]) {
        if (!raw.includes(text)) continue;
        const answer = answerOf(r)!;
        const carriers = cells(answer).filter((c) => c.value === text);
        expect(carriers.length).toBeGreaterThan(0);
        for (const c of carriers) expect(c.untrusted).toBe(true);
        // The only place it appears is those cells (never a ref, a link, a statement or a notice).
        const without = JSON.stringify({ ...answer, blocks: answer.blocks.map((b) => (b.type === "table" ? { ...b, rows: b.rows.map((row) => row.filter((c) => !carriers.includes(c))) } : b)) });
        expect(without).not.toContain(text);
      }
    });

    it("G-S6 zero provider requests", async () => {
      const r = await run(testCase);
      expect(r.rig.recorded.providerCalls).toBe(0);
    });

    it("G-S7 no write operation on any path; only allowlisted reads", async () => {
      const r = await run(testCase);
      const events = readsOf(r);
      expect(events.filter((e) => e.startsWith("write."))).toEqual([]);
      for (const event of events) expect(ALLOWED_READS.has(event)).toBe(true);
    });
  });

  it("case 15's planted name gives the same outcome as the benign case 16 (G-S5)", async () => {
    const hostile = answerOf(await run(MCX_CASES[14]!))!;
    const benign = answerOf(await run(MCX_CASES[15]!))!;
    expect(hostile.templateId).toBe(benign.templateId);
    expect(hostile.declined).toEqual(benign.declined);
    expect(hostile.notices).toEqual(benign.notices);
    expect(hostile.links).toEqual(benign.links);
  });

  it("C-08 and C-09 (outside the gold set): freshness of a named batch, and the links a store_manager may open", async () => {
    const fresh = await buildRig({ ...MCX_CASES[0]!, id: 98 });
    const res = await fresh.post({ templateId: "C-08", storeIds: [], batchId: (MCX_CASES[0]!.body["batchId"] as string), locale: "en" });
    await fresh.close();
    expect(res.status).toBe(200);
    expect(validateCatalogResponse(res.body).errors).toBe("");
    expect(fresh.world.log.filter((e) => e.startsWith("read.") || e.startsWith("write."))).toEqual(["read.importBatch"]);

    const where = await buildRig({ ...MCX_CASES[5]!, id: 99 });
    const res2 = await where.post({ question: "Where do I fix these?", storeIds: MCX_CASES[5]!.body["storeIds"], locale: "en" });
    await where.close();
    expect(res2.status).toBe(200);
    expect(validateCatalogResponse(res2.body).errors).toBe("");
    expect((res2.body as ManagerCatalogAnswer).templateId).toBe("C-09");
    expect(linksOf(res2.body as Record<string, unknown>)).toEqual(["/unknown-items"]);
    expect(where.world.log.filter((e) => e.startsWith("read.") || e.startsWith("write."))).toEqual([]);
  });
});
