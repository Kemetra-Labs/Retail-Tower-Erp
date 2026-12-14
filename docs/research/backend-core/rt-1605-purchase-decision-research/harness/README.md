# RT-1605 purchase-decision research harness (rerun, 2026-12)

> **Research harness, not product code. It authorizes nothing.** No product, build or workflow
> imports anything here, and no result here is a merchant-facing decision rule. Adopting any method
> below needs its own bounded issue under the normal architecture rules: Backend-Core owns retail
> decisions, and ERPNext stays the accounting engine.

- **Work Mode:** Verification (offline research on synthetic data).
- **Protocol:** RT-1605 protocol v2 with the v3 amendments A1–A7 (Confluence RETAIL).
- **Why this rerun:** the v2 run was frozen as REVISE (Jira RT-1605). The v2 rule B2 missed 3 of 10
  non-binding T seeds, and the daily MILP M1 hit its time limit on 30 of 30 C instances. The original
  archive was lost, so this harness was rebuilt from the protocol text, its defects were fixed, and it
  was run again.
- **Data:** synthetic only. No customer data. No network.

## Objective and limits (unchanged from the protocol)

The objective is strictly lexicographic:

1. **L1:** expected lost-sales value.
2. **L2:** expected waste value.
3. **L3:** net cost, which is outlay minus expected carry-over credit.

Expectations are taken over 2 delivery scenarios × 3 demand scenarios, with weights in multiples of
1/20, so every value is an exact rational. The hard limits H1–H8 cover:

- the purchase budget;
- the daily cash limit `K0 + r·t`;
- the supplier minimum order value;
- MOQ and order multiples;
- all-units price tiers;
- "buy β get φ" bonus lots with their own shelf life;
- FEFO selling.

## Files

| File | Role |
|---|---|
| `gen.py` | Deterministic synthetic instances: S1–S5 (with hand answers), T (2×2, small enough for brute force), M (20 products × 3 suppliers, 28 days), C (200 × 5, 60 days). `python gen.py fx` writes them byte-identically to `results/fixtures.sha256`. |
| `core.py` | Shared model: strict refusal check, prices and tiers, bonus lots, arrivals, cash calendar, FEFO simulation on event intervals, and exact evaluation of the three levels. |
| `validator.py` | Independent re-implementation of every hard limit and of the claimed objective values. It imports nothing from the other files. |
| `methods.py` | B0 (no order), B1 (cover rule, the declared v2 baseline, which may break limits), B2 (the v2 rule, kept to reproduce the defect), B2p (fixed B2 with feasibility repair), B3 (greedy), H1 (manager coverage rule), HS (portfolio of B2p and B3 starts plus local search). |
| `milp.py` | M1p, a compact event-interval MILP, and M1, the daily MILP. Both are solved level by level with HiGHS. |
| `engine.py` | Hardened decision pipeline `decide()`. The candidate pool is B0 → B3 → B2p → LS (fast local search) → HS → optional M1p. A final guard returns a plan only if both the evaluator and the independent validator pass it; if nothing passes, it returns `NO_SAFE_PLAN`. It also returns a lower-bound certificate for L1. |
| `suites.py` | Hand answers (S), brute-force optimality (T), refusal parity, adversarial plans. |
| `tests_engine.py` | Fuzzing, a brute-force sweep of the engine, validator mutants, determinism. |
| `bench.py`, `analyze.py`, `detail.py`, `oos.py`, `oos_levels.py` | Benchmark runner (one process per run, with peak RSS), protocol statistics (order-statistic LCB, Wilcoxon), pairwise economics, out-of-sample re-scoring. |
| `results/` | One row per run (`runs_M.csv`, `runs_C.csv`), protocol statistics (`analysis_*.json`), suites, engine tests, out-of-sample output, fixture hashes. Every method runs on identical inputs. Each row reports hard violations, cost per expected sold unit (`cpsu`), expected waste value, expected lost-sales value, peak cash as a fraction of the cash limit, expected stockout days, runtime and peak memory. An empty `cpsu` means the ratio is undefined (no expected sales, or no spend, as for B0); such cases are never counted as savings. |

**Dependencies (research only, not added to any product):** Python 3.13.18, `highspy` 1.16.0
(HiGHS), `numpy` 2.5.5. The frozen v2 run used Python 3.12.3. No requirements file is committed, on
purpose.

## Reproduce

Run from this folder:

```bash
python gen.py fx
python suites.py fx all                          # refusal, adversarial, S, T -> out_all.json
python tests_engine.py fuzz 1000
python tests_engine.py brute 400                 # add the word "exact" to run the MILP stage
python tests_engine.py mutants determinism
M=$(python -c "print(','.join(f'M{s}' for s in range(1001, 1031)))")
C=$(python -c "print(','.join(f'C{s}' for s in range(2001, 2031)))")
python bench.py run fx res_M B0,B1,B2,B2p,B3,H1,HS,ENG,M1,M1p,ENGX "$M" --jobs 4 --tl 300
python bench.py run fx res_C B0,B1,B2p,B3,H1,HS,ENG,M1p "$C" --jobs 4 --tl 300
python bench.py run fx res_C M1 C2001,C2002,C2003,C2016,C2017,C2018 --jobs 4 --tl 300
python bench.py run fx res_C ENGX C2001,C2004,C2006,C2012,C2016 --jobs 4 --tl 300
for d in res_M res_C; do
  python analyze.py $d
  python oos.py $d B3,B2p,H1,HS,ENG,M1p
  python oos_levels.py $d H1,B3,HS,ENG,M1p
  python detail.py $d ENG HS
done
```

`--tl` is the HiGHS time limit per lexicographic level. The machine had 4 cores, 15 GB of memory, and
ran 4 jobs in parallel, so wall times include contention.

## Results

### Correctness (final code)

| Check | Result |
|---|---|
| Refusal parity, core vs validator | 36 / 36 |
| Adversarial plans rejected | 12 / 12 (the control plan passes) |
| S1–S5 hand answers (B2, B2p, B3, HS, M1, M1p) | 5 / 5; the validator passes every hand plan |
| T suite vs brute force (20 seeds) | v2 B2 13/20; B2p 19/20 (misses 3014); B3 16/20; HS, M1, M1p, ENG, ENGX all 20/20 |
| Fuzz, 1000 random or corrupted inputs (deterministic, deadline and exact modes) | 537 accepted, 463 refused; 0 core/validator mismatches, 0 crashes, 0 unsafe plans, 0 `NO_SAFE_PLAN` |
| Engine vs brute force, 382 tiny instances | 373 / 382 optimal (with the exact stage: 382 / 382); L1 bound valid 382/382; every `exact_*` claim held |
| Validator mutants | 9 / 9 killed |
| Determinism (different `PYTHONHASHSEED`) | identical plans |
| Benchmark plans | 0 hard violations for every method except B1 (M 26/30, C 1/30, the declared v2 baseline); validator disagreements 0 |

The v2 defect is reproduced. B2 is not optimal on T seeds 3010 and 3047, which v2 classified as
non-binding. On 3030, 3040 and 3043 the brute-force optimum is the empty plan, so the v2 "slack at
the optimum" class is met trivially there.

### M: 30 instances, 20 products × 3 suppliers, 28 days

| Method | L1 vs M1p (median / max) | Wall time (median / max) | Peak RSS |
|---|---|---|---|
| B3 | +0.50% / +10.5% | 0.3 s / 0.6 s | 39 MB |
| HS | +0.07% / +3.2% | 2.9 s / 6.8 s | 172 MB |
| ENG (engine) | +0.07% / +3.2%; never worse than HS (better 2, equal 28) | 4.1 s / 9.2 s | 174 MB |
| M1p | best on 30/30 | 18 s / 41 s | 74 MB |
| ENGX (engine + M1p) | best on 30/30; L1 and L2 proven on 28/30 | 21 s / 42 s | 197 MB |
| M1 (daily) | same L1 and L2 as M1p on 30/30 | 171 s / 503 s | 1.07 GB |

- **Exactness of event intervals:** M1p reaches the same L1 and L2 as the daily M1 on all 30
  instances. L3 differs on 3 instances, where M1 is worse because level 3 runs at a 0.1% relative gap.
- **Protocol criteria, M1p vs HS:** median relative difference −0.07%, LCB −0.35%. Criteria c2, c3
  and c5 fail, so the difference is not material.
- **Out-of-sample** (3 held-out demand draws per instance), median excess total loss vs the best
  method: M1p 0.008%, HS and ENG 0.067%, B3 0.11%, B2p 0.36%, H1 4.8%. Compared with the coverage
  rule H1, ENG has 29.8% less lost-sales value and 4.6% less total loss.

### C: 30 instances, 200 products × 5 suppliers, 60 days

| Method | L1 vs M1p (median / max) | Wall time (median / max) | Peak RSS |
|---|---|---|---|
| B3 | +0.004% / +2.5% | 3.5 s / 7.7 s | 136 MB |
| HS | +0.002% / +1.8% | 138 s / 422 s | 2.06 GB |
| ENG (engine) | equal to HS on 30/30 | 188 s / 536 s | 2.06 GB |
| M1p (300 s per level) | best on 29/30; L1 proven optimal on 17/30; L1 gap ≤ 0.08% elsewhere | 748 s / 1373 s | 2.06 GB |
| M1 (daily, 6 instances) | +0.01% to +3.2% worse than M1p; time limit on every level | 1005 s / 1198 s | 2.90 GB |

- **ENG vs B3:** total economic loss is lower by 0.85% at the median, and by up to 3.75%.
- **M1p vs ENG:** lost-sales value is lower by up to 1.7%. Total loss can rise by up to 14.7%,
  because the lexicographic objective trades waste and spend for lost sales.
- **Out-of-sample, compared with the coverage rule H1:** ENG has 20.7% less lost-sales value, but 63%
  more waste and 34% more spend, so its flat total loss is 5.0% higher. See "Limitations".

### Defects found and fixed in this rerun

1. **v2 rule B2:** it is not optimal on binding instances. B2p claims exactness only when its own
   unconstrained plan fits every shared limit, and otherwise repairs the plan.
2. **B2p repair:** it cycled between suppliers. A move is now accepted only when total violation
   strictly decreases.
3. **HS:** it could be worse than its own B3 component (C2006, +4.9% L1), because the jump greedy
   ignored supplier minimums. Its starts now include the minimum-repaired greedy and plain B3. On
   C2006 it is now better than B3, and 2× faster.
4. **Engine fast path:** it overbought on loose C instances (+0.9 to +4.0 M EGP net cost vs HS). In
   deterministic mode the engine now also runs HS.
5. **Validator loopholes:** duplicate plan lines passed, core and validator refusals did not match,
   and the V5/V6 branches were dead code. All are fixed, and mutants are now 9/9 killed.
6. **Engine certificate and errors:** the exactness flags overstated what was proven. They are now
   `exact_L1`, `exact_L1_L2` and `exact_lex`, each tied to the plan actually returned. An unexpected
   error in any search stage now fails closed.
8. **Review fixes (PR review):** entity IDs must be non-empty strings in both core and validator.
   Domain sizes are counted before any grid is built. The exact stage respects the anytime budget.
   A rejected level cut in the MILP stops the lexicographic solve instead of continuing silently.
   The solver bound is used only when it is valid (a model with no integer columns reports its LP
   optimum). Re-running the benchmark methods on four M instances gave identical plans (28/28).
9. **Minor review fixes:**
   - The validator now matches core refusals for an empty bonus object and a boolean horizon.
   - The validator checks price and bonus claims against the actual plan lines.
   - Non-integer plan quantities are flagged before any arithmetic.
   - H1 ignores lots that have already expired, and never reads a disabled bonus's shelf life.
   - A MILP with no columns returns the empty plan.
   - The LCB coverage is now exact for very small groups (C's n=3 daily-MILP subsets: 0.875).
   - The benchmark runner deletes a stale result before each run.
   All 581 stored plans re-validate unchanged.
7. **Scale:** C runs crashed out of memory at 3.3–5.6 GB. The fixes were integer credit
   arithmetic, a bounded outcome cache and a heap-based greedy, which is 23× faster on C.

An independent validator agent re-checked the main claims. It refuted the earlier claim that two
validator mutants were equivalent (fixed by finding 5 above) and narrowed the M1p exactness claim
to L1 and L2. Both corrections are reflected above.

## Verdict (AC6)

**Proposed verdict: GO for direct calculation. The MILP adds no material improvement; this is a
negative result for the solver.** The verdict is evidence for owner reconciliation, not a Done decision.

- **Materiality threshold (AC1):** at least a 5% median improvement in cost per expected sold unit
  against the strongest valid simple baseline. No method meets it.
  - M1p vs HS: median −0.07% on M and 0.00% on C.
  - M1p vs the v4 baseline pool: −0.05% on M and 0.00% on C.
  - Criterion c2 fails in every comparison in `analysis_M.json` and `analysis_C.json`. c3 and c5 also
    fail for M1p.
- **Compute limits:** at C scale M1p stays within its compute limit on only 1/30 instances (c6), and
  the daily MILP on 0/6.
- **What suffices:** direct calculation, meaning greedy B3 or the hardened engine built on it. It has
  zero hard violations and is within 0.5% (M) and 0.004% (C) median lost-sales value of the MILP.
- **Not decided here:** AC1–AC2 (W1 formulation sign-off) and the objective question under
  "Limitations" belong to the owner.

## Recommendation

For RT-1605 the simplest method that is valid and economically competitive is **B3** (greedy). It
never broke a limit, and it is within 0.5% (M) and 0.004% (C) median L1 of the compact MILP, in
seconds.

**ENG** (the hardened engine) adds the B2p/HS portfolio, a dual guard and fail-closed behaviour. It
lowers total loss by a further 0.85% median on C, at about 3 minutes and 2 GB per C instance.

The daily MILP M1 is not viable at C scale. M1p is the right offline benchmark, and the optional
exact stage of the engine.

## Limitations

- **Synthetic data only.** Nothing here has seen real demand, real supplier terms or a till.
- **Weak certificate without the exact stage.** The Lagrangian L1 lower bound is valid but weak
  (median gap 52% on M, 25% on C). Only the exact stage gives tight gaps (≤ 0.0001% on M).
- **C-scale MILP.** M1p reaches its time limit on 29/30 instances at 300 s per level. Its L1 gap is
  small (≤ 0.08%), but L2 and L3 are not proven.
- **Objective choice.** Out-of-sample on C, putting lost sales first buys more stock than the
  coverage rule: 20.7% less lost-sales value, but 5.0% more flat total loss. Whether L1 should stay
  strictly first, or move to a margin-weighted objective, is an owner decision under the protocol.
  This harness does not make it.
- **Scope of brute-force proof.** Brute-force optimality covers only tiny (2×2) instances.
