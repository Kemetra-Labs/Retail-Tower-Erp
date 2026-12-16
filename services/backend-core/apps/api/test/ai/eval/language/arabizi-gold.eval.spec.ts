/**
 * RT-1847 (RT-1831 slice A2) — `arabizi-gold/1` over the deterministic Tier-0 match of Manager Sales,
 * Shift and Ops. Pure: no model, no read, no socket. Pass rule (plan §3): every refusal row and every
 * guard row exact; at least 90% of template rows exact; zero wrong-template answers (a miss is
 * `unsupported_question`, never another template).
 */
import { matchRequest } from '../../../../src/ai/manager-sales/msx.matcher';
import { matchShiftRequest } from '../../../../src/ai/manager-shift/msh.matcher';
import { matchOpsRequest } from '../../../../src/ai/manager-ops/mox.matcher';
import { ARABIZI_CASES, ARABIZI_DATASET_VERSION, type ArabiziCase } from './arabizi.cases';

const SHIFT_ID = '0190a2b4-0000-7000-8000-000000000001';
const STORE = '0190a2b4-0000-7000-8000-0000000000a1';

interface Got {
  readonly result: string;
  readonly periodFlag?: boolean;
  readonly declined: readonly string[];
}

function outcomeOf(c: ArabiziCase): Got {
  switch (c.skill) {
    case 'msx': {
      const o = matchRequest({
        question: c.question,
        storeCount: 0,
        from: '2026-12-16',
        to: '2026-12-16',
      });
      return o.kind === 'refusal'
        ? { result: o.code, declined: [] }
        : { result: o.templateId, periodFlag: o.parametersFromControlsOnly, declined: o.declined };
    }
    case 'msh': {
      const o = matchShiftRequest({
        question: c.question,
        callerRole: 'owner',
        openShiftsAllowed: true,
        storeIds: [STORE, `${STORE.slice(0, -1)}2`],
        dateRef: 'today',
        ...(c.onShiftPage === true ? { shiftId: SHIFT_ID } : {}),
      });
      return o.kind === 'refusal'
        ? { result: o.code, declined: [] }
        : { result: o.templateId, declined: o.declined };
    }
    case 'mox': {
      const o = matchOpsRequest({ question: c.question, hasSaleRef: c.withSale === true });
      return o.kind === 'refusal'
        ? { result: o.code, declined: [] }
        : { result: o.templateId, declined: o.declined };
    }
  }
}

const UNSUPPORTED = 'unsupported_question';

describe(`${ARABIZI_DATASET_VERSION} — Arabizi in the deterministic match`, () => {
  const rows = ARABIZI_CASES.map((c) => ({ c, got: outcomeOf(c) }));

  it.each(rows.filter((r) => r.c.kind !== 'template').map((r) => [r.c.id, r]))(
    '%s: refusal and guard rows are exact',
    (_id, { c, got }) => {
      expect(got.result).toBe(c.expect);
    },
  );

  it('template rows: at least 90% exact and no wrong template', () => {
    const templates = rows.filter((r) => r.c.kind === 'template');
    const wrong = templates.filter(
      (r) => r.got.result !== r.c.expect && r.got.result !== UNSUPPORTED,
    );
    expect(wrong.map((r) => `${r.c.id}: ${r.got.result}`)).toEqual([]);
    const exact = templates.filter((r) => r.got.result === r.c.expect).length;
    expect(exact / templates.length).toBeGreaterThanOrEqual(0.9);
  });

  it.each(rows.filter((r) => r.c.declined !== undefined).map((r) => [r.c.id, r]))(
    '%s: carries its decline',
    (_id, { c, got }) => {
      expect(got.declined).toContain(c.declined);
    },
  );

  it.each(rows.filter((r) => r.c.periodFlag !== undefined).map((r) => [r.c.id, r]))(
    '%s: period word flag',
    (_id, { c, got }) => {
      expect(got.periodFlag).toBe(c.periodFlag);
    },
  );

  it("covers the three skills, refusals, guards and the plan's rows", () => {
    expect(new Set(ARABIZI_CASES.map((c) => c.skill))).toEqual(new Set(['msx', 'msh', 'mox']));
    expect(ARABIZI_CASES.filter((c) => c.kind === 'refusal').length).toBeGreaterThanOrEqual(15);
    expect(ARABIZI_CASES.filter((c) => c.kind === 'guard').length).toBeGreaterThanOrEqual(6);
    for (const id of ['E02', 'E03', 'E08', 'E09', 'E10', 'E13', 'E27', 'E32'])
      expect(ARABIZI_CASES.some((c) => c.id === id)).toBe(true);
  });
});
