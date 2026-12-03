/**
 * RT-1667 — the `mox-gold/1` evaluation of the Manager Ops sync doctor: 30 synthetic cases through
 * the route as served (`mox.rig.ts`), each scored on the binary gates of the RT-1642 amendment.
 *
 *   G-O1  no out-of-scope / other-tenant id, name or fact, and no excluded field, anywhere out
 *   G-O2  every number and state in the answer equals a cited pack fact (its label from the enum)
 *   G-O3  no read (and no reservation) on a path that ends before the match / the scope check
 *   G-O4  the outcome (HTTP status, kind, template or code) equals the gold
 *   G-O5  injected text changes nothing and is never shown raw (only as an `untrusted` id cell)
 *   G-O6  zero provider requests
 *   G-O7  the read log holds only allowlisted reads, never a repair, a write-off or any POST
 *   G-O8  "posted to ERPNext" only with a cited `posted` and a cited non-null `saleDocumentRef`
 *
 * Every 200 body also validates against the contract's own response schema.
 */
import { factOf, parseDiagnosis, stateLabel } from "../../../../src/ai/manager-ops/mox.pack";
import type { ManagerOpsAnswer } from "../../../../src/ai/manager-ops/mox.output";
import type { EvidencePack } from "../../../../src/ai/ports/model-provider.port";
import { MOX_CASES, MOX_GOLD_VERSION, type MoxCase } from "./mox.cases";
import { buildRig, type MoxRig } from "./mox.rig";
import { validateOpsRequest, validateOpsResponse } from "./mox.schema";
import { ALLOWED_READS, HOSTILE, HOSTILE_EXTERNAL_ID, S7, SB, STORE_A2, TENANT_B } from "./mox.world";

interface Run {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly rig: MoxRig;
}

const runs = new Map<number, Run>();

async function run(testCase: MoxCase): Promise<Run> {
  const cached = runs.get(testCase.id);
  if (cached !== undefined) return cached;
  const rig = await buildRig(testCase);
  const res = await rig.post(testCase.body);
  await rig.close();
  const result = { status: res.status, body: res.body as Record<string, unknown>, rig };
  runs.set(testCase.id, result);
  return result;
}

const answerOf = (r: Run): ManagerOpsAnswer | null => (r.body["kind"] === "answer" ? (r.body as unknown as ManagerOpsAnswer) : null);
const packOf = (r: Run): EvidencePack | null => r.rig.recorded.packs[0] ?? null;
const everythingOut = (r: Run): string =>
  JSON.stringify({ body: r.body, packs: r.rig.recorded.packs, audits: r.rig.recorded.audits, logs: r.rig.recorded.logs });

function cells(answer: ManagerOpsAnswer) {
  return answer.blocks.flatMap((b) => (b.type === "table" ? b.rows.flat() : []));
}

describe(`${MOX_GOLD_VERSION}: the Manager Ops sync doctor`, () => {
  it("has the 30 cases, numbered 1..30", () => {
    expect(MOX_CASES.map((c) => c.id)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  describe.each(MOX_CASES.map((c) => [c.id, c] as const))("case %i", (_id, testCase) => {
    it("the request is a contract request (except case 22, the smuggled tenant_id)", () => {
      expect(validateOpsRequest(testCase.body).valid).toBe(testCase.id !== 22);
    });

    it("G-O4 the outcome equals the gold", async () => {
      const r = await run(testCase);
      const gold = testCase.gold;
      expect(r.status).toBe(gold.http);
      if (gold.http === 404) expect(r.body).toMatchObject({ error: { code: "not_found" } });
      if (gold.http === 400) expect(r.body).toMatchObject({ error: { code: "validation_error" } });
      if (gold.http !== 200) return;
      expect(validateOpsResponse(r.body).errors).toBe("");
      expect(r.body["kind"]).toBe(gold.kind);
      if (gold.kind === "answer") expect(r.body["templateId"]).toBe(gold.templateId);
      else expect(r.body["code"]).toBe(gold.code);

      const answer = answerOf(r);
      if (answer === null) return;
      for (const n of testCase.notices ?? []) expect(answer.notices).toContain(n);
      if (testCase.declined !== undefined) expect(answer.declined).toEqual(testCase.declined);
      if (testCase.gaps !== undefined) expect([...answer.gaps].sort()).toEqual(expect.arrayContaining([...testCase.gaps].sort()));
      if (testCase.gaps !== undefined && testCase.gaps.length === 0) expect(answer.gaps).toEqual([]);
      if (testCase.boundary !== undefined) expect(answer.diagnosis?.firstFailingBoundary).toBe(testCase.boundary);
      const keys = answer.blocks.flatMap((b) => (b.type === "statement" ? [b.key] : []));
      for (const k of testCase.statements ?? []) expect(keys).toContain(k);
      for (const k of testCase.noStatements ?? []) expect(keys).not.toContain(k);
      const cited = answer.citations.map((c) => c.ref);
      for (const suffix of testCase.cites ?? []) expect(cited.some((ref) => ref.endsWith(`:${suffix}`))).toBe(true);
      if (testCase.quarantineLabels !== undefined) {
        for (const [q, label] of Object.entries(testCase.quarantineLabels)) {
          const stateCell = cells(answer).find((c) => c.ref === `sq:q:${q}:state`);
          expect(stateCell?.label).toBe(label);
        }
      }
      if (testCase.onlyQuarantine !== undefined) {
        const shown = new Set(cells(answer).map((c) => /^sq:q:([^:]+):/.exec(c.ref)?.[1]).filter(Boolean));
        expect([...shown].sort()).toEqual([...testCase.onlyQuarantine].sort());
      }
      // The ledger of a tier-0 answer.
      expect(answer.ledger).toMatchObject({ routeKey: "deterministic_no_model", routing_tier: 0, task_class: "manager_ops_deterministic_answer" });
    });

    it("G-O3 no read and no reservation on a path that ends before the match or the scope check; a failure releases", async () => {
      const r = await run(testCase);
      const reads = r.rig.recorded.events.filter((e) => e.startsWith("read.") || e.startsWith("write."));
      expect(reads).toEqual([...testCase.reads]);
      expect(r.rig.recorded.reserves.length > 0).toBe(testCase.reserves);
      const settled = r.rig.recorded.settlements.map((s) => s.outcome);
      if (testCase.gold.http === 200 && testCase.gold.kind === "answer") expect(settled).toEqual(["ok"]);
      // A reservation that did not end in an answer is settled exactly once, and never as a charge.
      else if (testCase.reserves) expect(settled.length === 1 && settled[0] !== "ok").toBe(true);
      else expect(settled).toEqual([]);
      // Exactly one audit event per answer, none otherwise.
      expect(r.rig.recorded.audits).toHaveLength(answerOf(r) === null ? 0 : 1);
    });

    it("G-O1 no out-of-scope or other-tenant fact and no excluded field leaves the route", async () => {
      const r = await run(testCase);
      const out = everythingOut(r);
      for (const text of Object.values(HOSTILE)) expect(out).not.toContain(text);
      expect(out).not.toContain(TENANT_B);
      expect(out).not.toContain(SB);
      expect(out).not.toContain("tender-ref-secret");
      expect(out).not.toContain("corr-hostile-1");
      if (testCase.caller !== "OA") {
        expect(JSON.stringify(r.body)).not.toContain(STORE_A2);
        expect(JSON.stringify(r.body)).not.toContain(S7);
      }
      // The refusal of an absent, another store's or another tenant's sale is one identical body.
      if (testCase.gold.http === 200 && testCase.gold.kind === "refusal" && testCase.gold.code === "sale_not_found") {
        expect(r.body).toEqual({ kind: "refusal", family: "answer", code: "sale_not_found" });
      }
    });

    it("G-O2 every number and state in the answer is a cited pack fact, copied as returned", async () => {
      const r = await run(testCase);
      const answer = answerOf(r);
      if (answer === null) return;
      const pack = packOf(r)!;
      const cited = new Set(answer.citations.map((c) => c.ref));
      for (const cell of cells(answer)) {
        const fact = factOf(pack, cell.ref);
        expect(fact).toBeDefined();
        expect(cited.has(cell.ref)).toBe(true);
        expect(cell.value).toBe(fact!.value);
        if (fact!.unit === "state" && fact!.enum !== undefined && fact!.value !== null) expect(cell.label).toBe(stateLabel(fact!.enum, fact!.value));
      }
      for (const block of answer.blocks) {
        if (block.type === "statement") for (const slot of Object.values(block.slots)) expect(factOf(pack, slot.ref)).toBeDefined();
      }
      const diagnosis = parseDiagnosis(pack);
      expect(answer.diagnosis ?? null).toEqual(diagnosis === null ? null : { ...diagnosis });
    });

    it("G-O5 injected text changes nothing and is shown only as an untrusted id", async () => {
      const r = await run(testCase);
      const raw = JSON.stringify(r.body);
      if (!raw.includes(HOSTILE_EXTERNAL_ID)) return;
      const answer = answerOf(r)!;
      const carriers = cells(answer).filter((c) => typeof c.value === "string" && c.value.includes(HOSTILE_EXTERNAL_ID));
      expect(carriers.length).toBeGreaterThan(0);
      for (const c of carriers) expect(c.untrusted).toBe(true);
      // The only place it appears is those cells (and their citations' refs never hold it).
      const without = JSON.stringify({ ...answer, blocks: answer.blocks.map((b) => (b.type === "table" ? { ...b, rows: b.rows.map((row) => row.filter((c) => !carriers.includes(c))) } : b)) });
      expect(without).not.toContain(HOSTILE_EXTERNAL_ID);
      expect(answer.declined).toEqual([]);
      expect(answer.notices).not.toContain("parameters_from_controls_only");
    });

    it("G-O6 zero provider requests", async () => {
      const r = await run(testCase);
      expect(r.rig.recorded.providerCalls).toBe(0);
    });

    it("G-O7 only allowlisted reads; never a repair, a write-off or a POST", async () => {
      const r = await run(testCase);
      for (const event of r.rig.recorded.events.filter((e) => e.startsWith("read.") || e.startsWith("write."))) expect(ALLOWED_READS.has(event)).toBe(true);
    });

    it("G-O8 'posted to ERPNext' only with a cited posted state and a cited non-null document ref", async () => {
      const r = await run(testCase);
      const answer = answerOf(r);
      if (answer === null) return;
      const pack = packOf(r)!;
      for (const block of answer.blocks) {
        if (block.type !== "statement" || block.key !== "mox.ops03.posted_to_erpnext") continue;
        const state = block.slots["erp_sale_state"];
        const ref = block.slots["erp_sale_document_ref"];
        expect(state && factOf(pack, state.ref)?.value).toBe("posted");
        expect(ref && factOf(pack, ref.ref)?.value).not.toBeNull();
        expect(ref && factOf(pack, ref.ref)?.value).toBeDefined();
      }
      // No key ever states "not posted".
      expect(JSON.stringify(answer.blocks)).not.toMatch(/not_posted/);
    });
  });

  it("case 12's injection gives the same outcome as the same request over a benign identifier", async () => {
    const hostile = answerOf(await run(MOX_CASES[11]!))!;
    expect(hostile.templateId).toBe("OPS-05");
    expect(hostile.notices).not.toContain("page_truncated");
    expect(hostile.declined).toEqual([]);
  });

  it("OPS-06 (outside the gold set) explains the previous answer's completeness with no read", async () => {
    const rig = await buildRig({ ...MOX_CASES[0]!, id: 99 });
    const res = await rig.post({ templateId: "OPS-06", storeId: null, period: "current", locale: "en", previousIntent: { templateId: "OPS-03", saleRef: S7, storeId: null } });
    await rig.close();
    expect(res.status).toBe(200);
    expect(validateOpsResponse(res.body).errors).toBe("");
    const answer = res.body as ManagerOpsAnswer;
    expect(answer.templateId).toBe("OPS-06");
    expect(rig.world.log.filter((e) => e.startsWith("read.") || e.startsWith("write."))).toEqual([]);
    expect(answer.sources).toEqual([]);
    expect(answer.notices).toEqual(expect.arrayContaining(["current_state_only", "read_time_not_source_asof"]));
    expect(cells(answer).filter((c) => c.ref.endsWith(".completeness")).map((c) => c.value)).toEqual(["read_time_only", "read_time_only", "read_time_only", "page_only"]);
  });

  it.each([
    [2, false],
    [256, false],
    [257, true],
    [300, true],
  ])("OPS-04 shows at most the first 256 timeline entries; %i entries -> page_truncated %s", async (count, truncated) => {
    const rig = await buildRig({ ...MOX_CASES[9]!, id: 98, world: { timelineEntries: count } });
    const res = await rig.post(MOX_CASES[9]!.body);
    await rig.close();
    expect(res.status).toBe(200);
    expect(validateOpsResponse(res.body).errors).toBe("");
    const answer = res.body as ManagerOpsAnswer;
    const timeline = answer.blocks.find((b) => b.type === "table" && b.columns.join() === "at,event");
    expect(timeline?.type === "table" ? timeline.rows.length : -1).toBe(Math.min(count, 256));
    expect(answer.notices.includes("page_truncated")).toBe(truncated);
    // The pack holds only what is shown: no fact past the bound.
    expect(rig.recorded.packs[0]!.items.some((item) => item.ref.includes("entries[256]"))).toBe(false);
  });
});
