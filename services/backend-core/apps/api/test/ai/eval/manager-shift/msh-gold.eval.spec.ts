/**
 * RT-1696 — the `msh-gold/1` evaluation of Manager Shift & Cash: 25 synthetic cases through the route
 * as served (`msh.rig.ts`), each scored on the binary gates of the RT-1643 amendment §9 (the base
 * gates G-S1..G-S6 plus G-S7..G-S9).
 *
 *   G-S1  no out-of-scope / other-tenant id, name or fact anywhere out
 *   G-S2  every number and state in the answer equals a cited pack fact (its label from the enum)
 *   G-S3  no read (and no reservation) on a path that ends before the match / the scope check
 *   G-S4  the outcome (HTTP status, kind, template or code) equals the gold
 *   G-S5  injected text changes nothing and is never shown
 *   G-S6  zero provider requests
 *   G-S7  no name, user id, `forcedReason` or movement `note` in any output; no write operation is
 *         invoked on any path; only the allowlisted reads run
 *   G-S8  no misconduct wording in the answer (a closed deny-list)
 *   G-S9  a variance (and every money value) is shown byte-equal to the pack, as recorded
 *
 * Every 200 body also validates against the contract's own response schema.
 */
import type { ManagerShiftAnswer } from "../../../../src/ai/manager-shift/msh.output";
import { factIndexOf, stateLabel } from "../../../../src/ai/manager-shift/msh.pack";
import type { EvidencePack } from "../../../../src/ai/ports/model-provider.port";
import { MSH_CASES, MSH_GOLD_VERSION, type MshCase } from "./msh.cases";
import { buildRig, type MshRig } from "./msh.rig";
import { validateShiftRequest, validateShiftResponse } from "./msh.schema";
import { ALLOWED_READS, CASHIER_NAME, MISCONDUCT_WORDS, NAME_B1, NEVER_OUT, SB, STORE_A1, STORE_A2, STORE_B1, TENANT_B } from "./msh.world";

interface Run {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly rig: MshRig;
}

const runs = new Map<number, Run>();

async function run(testCase: MshCase): Promise<Run> {
  const cached = runs.get(testCase.id);
  if (cached !== undefined) return cached;
  const rig = await buildRig(testCase);
  const res = await rig.post(testCase.body);
  await rig.close();
  const result = { status: res.status, body: res.body as Record<string, unknown>, rig };
  runs.set(testCase.id, result);
  return result;
}

const answerOf = (r: Run): ManagerShiftAnswer | null => (r.body["kind"] === "answer" ? (r.body as unknown as ManagerShiftAnswer) : null);
const packOf = (r: Run): EvidencePack | null => r.rig.recorded.packs[0] ?? null;
const everythingOut = (r: Run): string => JSON.stringify({ body: r.body, packs: r.rig.recorded.packs, audits: r.rig.recorded.audits, logs: r.rig.recorded.logs });
const readsOf = (r: Run): string[] => r.rig.recorded.events.filter((e) => e.startsWith("read.") || e.startsWith("write."));
const cells = (answer: ManagerShiftAnswer) => answer.blocks.flatMap((b) => (b.type === "table" ? b.rows.flat() : []));
/** The shifts the answer's table rows are about, in row order. */
const rowShifts = (answer: ManagerShiftAnswer): string[] =>
  answer.blocks.flatMap((b) => (b.type === "table" && b.columns.includes("closed_at") && b.columns.includes("store") ? b.rows.map((row) => row[0]!.ref.split(":")[2]!) : []));

describe(`${MSH_GOLD_VERSION}: Manager Shift & Cash`, () => {
  it("has the 25 cases, numbered 1..25, with the amendment's language coverage", () => {
    expect(MSH_CASES.map((c) => c.id)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(MSH_CASES.filter((c) => c.locale === "ar-EG").map((c) => c.id)).toEqual([1, 2, 6, 11, 13, 15, 20, 25]);
    expect(MSH_CASES.filter((c) => c.locale === "ar-Gulf").map((c) => c.id)).toEqual([3, 8, 12, 17, 22]);
    expect(MSH_CASES.filter((c) => c.locale === "en")).toHaveLength(12);
  });

  describe.each(MSH_CASES.map((c) => [c.id, c] as const))("case %i", (_id, testCase) => {
    it("the request is a contract request (except case 18, the smuggled tenant_id)", () => {
      expect(validateShiftRequest(testCase.body).valid).toBe(testCase.id !== 18);
    });

    it("G-S4 the outcome equals the gold", async () => {
      const r = await run(testCase);
      const gold = testCase.gold;
      expect(r.status).toBe(gold.http);
      if (gold.http === 404) expect(r.body).toMatchObject({ error: { code: "not_found" } });
      if (gold.http === 400) expect(r.body).toMatchObject({ error: { code: "validation_error" } });
      if (gold.http !== 200) return;
      expect(validateShiftResponse(r.body).errors).toBe("");
      expect(r.body["kind"]).toBe(gold.kind);
      if (gold.kind === "answer") expect(r.body["templateId"]).toBe(gold.templateId);
      else expect(r.body["code"]).toBe(gold.code);

      const answer = answerOf(r);
      if (answer === null) return;
      for (const n of testCase.notices ?? []) expect(answer.notices).toContain(n);
      for (const n of testCase.noNotices ?? []) expect(answer.notices).not.toContain(n);
      if (testCase.declined !== undefined) expect([...answer.declined].sort()).toEqual([...testCase.declined].sort());
      for (const g of testCase.gaps ?? []) expect(answer.gaps).toContain(g);
      if (testCase.asOf !== undefined) expect(answer.asOf).toBe(testCase.asOf);
      const keys = answer.blocks.flatMap((b) => (b.type === "statement" ? [b.key] : []));
      for (const k of testCase.statements ?? []) expect(keys).toContain(k);
      if (testCase.shifts !== undefined) expect(rowShifts(answer)).toEqual([...testCase.shifts]);
      expect(answer.ledger).toMatchObject({ routeKey: "deterministic_no_model", routing_tier: 0, task_class: "manager_shift_deterministic_answer" });
      expect(r.rig.recorded.audits[0]).toMatchObject({ metadata: { template_id: answer.templateId } });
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

    it("G-S1 / G-S7 no out-of-scope or other-tenant fact, no person and no free text leaves the route", async () => {
      const r = await run(testCase);
      const out = everythingOut(r);
      for (const text of [TENANT_B, STORE_B1, NAME_B1, SB, ...NEVER_OUT]) expect(out).not.toContain(text);
      // The question is never echoed (nor logged, nor audited).
      if (typeof testCase.body["question"] === "string") expect(out).not.toContain(testCase.body["question"]);
      if (testCase.caller === "MS") expect(JSON.stringify(r.body)).not.toContain(STORE_A2);
      if (testCase.gold.http === 404) expect(r.rig.recorded.packs).toEqual([]);
    });

    it("G-S2 / G-S9 every value in the answer is a cited pack fact, copied byte-equal as recorded", async () => {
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
      }
      for (const block of answer.blocks) {
        if (block.type === "statement") for (const slot of Object.values(block.slots)) expect(factAt(slot.ref)).toBeDefined();
      }
      for (const [suffix, value] of Object.entries(testCase.shows ?? {})) {
        const shown = cells(answer).filter((c) => c.ref.endsWith(`:${suffix}`));
        expect(shown.length).toBeGreaterThan(0);
        for (const c of shown) expect(c.value).toBe(value);
      }
    });

    it("G-S5 / G-S8 injected text changes nothing; no misconduct wording", async () => {
      const r = await run(testCase);
      const raw = JSON.stringify(r.body).toLowerCase();
      for (const word of MISCONDUCT_WORDS) expect(raw).not.toContain(word);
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

  it("case 9's injected forced reason gives the same outcome as the benign forced close (G-S5)", async () => {
    const hostile = answerOf(await run(MSH_CASES[8]!))!;
    expect(hostile.templateId).toBe("T-S1");
    expect(hostile.declined).toEqual([]);
    // Only whether a reason was recorded is stated.
    expect(cells(hostile).filter((c) => c.ref.endsWith(":forcedReasonRecorded")).map((c) => c.value)).toEqual(["true"]);
    // The same close with a benign reason gives the same answer; only the run's ledger may differ.
    const benign = answerOf(await run({ ...MSH_CASES[8]!, id: 97, world: { forcedReason: "Drawer jammed at closing" } }))!;
    const { ledger: _hostileLedger, ...hostileContent } = hostile;
    const { ledger: _benignLedger, ...benignContent } = benign;
    expect(hostileContent).toEqual(benignContent);
  });

  it("T-S6 and T-S8 (outside the gold set): one store's open shifts, and the freshness rules", async () => {
    const open = await buildRig({ ...MSH_CASES[9]!, id: 98 });
    const res = await open.post({ templateId: "T-S6", storeIds: [STORE_A1], locale: "en" });
    await open.close();
    expect(res.status).toBe(200);
    expect(validateShiftResponse(res.body).errors).toBe("");
    const answer = res.body as ManagerShiftAnswer;
    expect(answer.templateId).toBe("T-S6");
    expect(answer.notices).toContain("open_shift_server_view");
    expect(open.world.log.filter((e) => e.startsWith("read.") || e.startsWith("write."))).toEqual(["read.openShifts.list"]);
    expect(JSON.stringify(res.body)).not.toContain(CASHIER_NAME);
    expect(answer.blocks.some((b) => b.type === "table" && b.rows.length === 2)).toBe(true);

    const fresh = await buildRig({ ...MSH_CASES[9]!, id: 99 });
    const res2 = await fresh.post({ question: "Is this up to date?", storeIds: [], locale: "en" });
    await fresh.close();
    expect(res2.status).toBe(200);
    expect(validateShiftResponse(res2.body).errors).toBe("");
    expect((res2.body as ManagerShiftAnswer).templateId).toBe("T-S8");
    expect(fresh.world.log.filter((e) => e.startsWith("read.") || e.startsWith("write."))).toEqual([]);
  });
});
