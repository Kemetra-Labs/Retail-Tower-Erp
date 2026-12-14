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

## Objective and limits

> **Objective decision (2026-12-14, recorded on RT-1605).** The engine's default objective is now
> `loss`: minimum expected total economic loss, meaning lost-sales value plus waste value plus net
> cost. The protocol's lexicographic objective below stays available as `objective="lex"`. Setting
> `engine.DEFAULT_OBJECTIVE = "lex"` reverses the decision. The AC1/AC6 results below were measured
> under the protocol's lexicographic objective and do not change. The loss results are in
> [Loss objective](#loss-objective-2026-12-14).

The protocol objective is strictly lexicographic:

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
| `methods.py` | The objective switch (`objective("lex" | "loss")`, `key3`). Methods: B0 (no order), B1 (cover rule, the declared v2 baseline, which may break limits), B2 (the v2 rule, kept to reproduce the defect), B2p (fixed B2 with feasibility repair), B3 (greedy), H1 (manager coverage rule), HS (portfolio of B2p and B3 starts plus local search). |
| `milp.py` | M1p, a compact event-interval MILP, and M1, the daily MILP. Under `lex` they are solved level by level with HiGHS; under `loss` as one level. |
| `engine.py` | Hardened decision pipeline `decide()`. The candidate pool is B0 → B3 → B2p → LS (fast local search) → HS → optional M1p. A final guard returns a plan only if both the evaluator and the independent validator pass it; if nothing passes, it returns `NO_SAFE_PLAN`. It also returns a lower-bound certificate for L1. |
| `suites.py` | Hand answers (S), brute-force optimality (T), refusal parity, adversarial plans. |
| `tests_engine.py` | Fuzzing, a brute-force sweep of the engine, validator mutants, determinism. |
| `bench.py`, `analyze.py`, `detail.py`, `oos.py`, `oos_levels.py`, `an_loss.py` | Benchmark runner (one process per run, with peak RSS), protocol statistics (order-statistic LCB, Wilcoxon), pairwise economics, out-of-sample re-scoring. |
| `shadow.py` | Shadow validation on a synthetic store: a rolling weekly purchasing simulation with its own day-by-day simulator (see "Shadow validation"). |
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
python bench.py run fx res_M B3L,B2pL,HSL,ENGL,M1pL "$M" --jobs 4 --tl 300   # "L" = objective loss
python bench.py run fx res_C B3L,HSL,ENGL,M1pL "$C" --jobs 3 --tl 300
python bench.py run fx res_M ENGFL "$M" --jobs 4 --tl 120    # light engine path
python bench.py run fx res_C ENGFL "$C" --jobs 3 --tl 120
python bench.py run fx res_D60 ENGDL "$C" --jobs 3 --tl 60    # fixed deadline: --tl is the deadline
python bench.py run fx res_D120 ENGDL "$C" --jobs 3 --tl 120
python bench.py run fx res_D10M ENGDL "$M" --jobs 3 --tl 10
python tests_engine.py brute 400 loss          # add "exact" to run the MILP stage
for s in $(seq 101 120); do      # shadow validation, synthetic store; @g: lost sales x g, #H: horizon in days
  python shadow.py run sh_res $s loose H1,B3L,ENGFL,B3L@1.5,ENGFL@1.5,B3L@2,ENGFL@2,ENGFL@3,H1#28,B3L#28,ENGFL#21,ENGFL#28,ENGFL#42,ENGFL@2#28
  python shadow.py run sh_res $s tight H1,B3L,ENGFL,H1#28,B3L#28,ENGFL#28
done
python shadow.py report sh_res > results/shadow.txt
for d in res_M res_C; do
  python an_loss.py $d H1,ENG,M1p,B3L,HSL,ENGL,ENGFL,M1pL M1pL
  python oos_levels.py $d H1,ENG,ENGL,ENGFL,M1pL,HSL,B3L
  python oos.py $d H1,ENG,M1p,B3L,HSL,ENGL,ENGFL,M1pL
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

## Loss objective (2026-12-14)

Same fixtures and machine as above. Methods with an `L` suffix run under objective `loss`. Out of
sample means 3 held-out demand draws per instance (`oos_levels.py`), summed over all instances. All
loss plans pass the evaluator and the independent validator with 0 hard violations.

**Declared check (written on RT-1605 before the runs):** out of sample on both M and C, ENGL must
have lower total loss than H1 (the manager coverage rule) and lower than ENG (the lexicographic
engine), with 0 hard violations. **It passes on both.**

| Out of sample vs H1 | Lost-sales value | Waste value | Net cost | **Total loss** | Stockout days per product |
|---|---|---|---|---|---|
| M: ENG (lex) | −29.8% | −17.2% | +17.0% | **−4.6%** | 3.97 (H1 5.42) |
| M: ENGL (loss) | −17.9% | −21.2% | +2.6% | **−7.1%** | 5.13 |
| C: ENG (lex) | −20.7% | +63.4% | +34.2% | **+5.0%** | 16.69 (H1 21.00) |
| C: ENGL (loss) | −6.3% | −53.5% | −1.3% | **−6.7%** | 19.86 |

The loss objective accepts more stockouts than lex (but fewer than H1) to buy much less stock that
expires. That trade is the decision.

| In sample, total loss vs M1pL | M median / max | M runtime median / max | C median / max | C runtime median / max | C peak memory |
|---|---|---|---|---|---|
| B3L (greedy) | +0.05% / +1.2% | 0.1 s / 0.2 s | +0.10% / +1.3% | 1.7 s / 4.7 s | 104 MB |
| HSL | +0.002% / +0.15% | 3.3 s / 8.7 s | +0.03% / +0.52% | 134 s / 482 s | 2.2 GB |
| ENGL | +0.002% / +0.15% | 4.4 s / 9.2 s | +0.03% / +0.52% | 175 s / 621 s | 2.2 GB |
| M1pL | reference | 1.8 s / 3.0 s | reference | 90 s / 301 s | 0.5 GB |

- M1pL is proven optimal (gap ≤ 0.01% of total loss) on 30/30 M instances. On C it is proven on
  26/30; the other 4 hit the 300 s limit with a gap ≤ 0.12% of total loss. With one level instead
  of three it runs 8× (C) to 10× (M) faster than M1p, by median runtime. The level constant is the
  HiGHS objective offset, so the gap is measured on the whole objective (review of #1158).
- Greedy B3L alone, in seconds: in sample, its median total loss is +0.05% (M) and +0.10% (C) above
  M1pL. Out of sample, its median excess over the best tested plan (`oos.py`, the lowest re-scored
  loss among the frozen plans, not an optimum) is 0.040% (M) and 0.119% (C).

**Light engine path (ENGFL).** `decide(..., exact_stage=True, portfolio=False)` skips the HS
portfolio, whose full candidate grids take up to 2.2 GB on C. It also skips the pairwise
local-search rounds, which took 254 of 296 s on C2012 and made the runtime hard to predict. The MILP
does that improvement instead, with 120 s per level, warm-started from the best of B3, B2p and LS
(single-product moves only). If HiGHS is not installed, the engine runs HS and the pairwise rounds
anyway. Same fixtures, objective `loss`, 0 hard violations:

| In sample, total loss vs M1pL | M median / max | M runtime median / max | C median / max | C runtime median / max | C peak memory |
|---|---|---|---|---|---|
| ENGL (with HS) | +0.002% / +0.15% | 4.4 s / 9.2 s | +0.03% / +0.52% | 175 s / 621 s | 2.2 GB |
| ENGFL (light) | +0.000% / +0.000% | 3.3 s / 6.1 s | +0.002% / +0.34% | 123 s / 158 s | 0.5 GB |

Out of sample, total loss vs H1 is −7.1% on M and −6.7% on C for both paths. The light path is better
or equal in sample on every summary above, with a quarter of the memory, and its C runtime stays
within about 40 s of the MILP time limit. This makes it the recommended configuration where HiGHS is
available.

Dropping the pairwise rounds was measured against the light path that still ran them, on the 30 C
instances at the same 120 s limit: 27 plans were identical, 3 were worse by at most 0.039% of total
loss, the median gap to M1pL stayed +0.002%, and the maximum runtime fell from 403 s to 158 s. With a
60 s limit, the median gap is +0.020% and the maximum runtime 102 s. With 10 s or 30 s and the
pairwise rounds still on, the runtime still reached 293 s and 303 s, because the rounds, not the
MILP, took the time.

**Fixed deadline (ENGDL).** With `decide(..., deadline_s=T, exact_stage=True, portfolio=False)` the
engine aims to return within T seconds. The deadline is cooperative, not a hard cap: it is checked
between products and rounds, the MILP gets the time that is left, and building the model or
validating the plan can run past it. Before #1161 the light path still ran the pairwise rounds in
this mode, and they used up the deadline: at 60 s the MILP never started on 9 of the 30 C
instances. The light path now skips them in this mode too, so the MILP gets that time
(`results/anytime_loss.txt`):

| C, total loss vs M1pL, median / max | 60 s deadline | 120 s deadline |
|---|---|---|
| Before (pairwise rounds on) | +0.031% / +0.55% (MILP ran on 21/30) | +0.007% / +0.55% (27/30) |
| After | +0.027% / +0.34% (30/30) | +0.004% / +0.34% (30/30) |

Per instance at 60 s: 8 plans better (by up to 0.27%), 21 the same, 1 worse by 0.028%. At 120 s: 9
better (up to 0.36%), 19 the same, 2 worse by at most 0.025%. Every run here finished within its
deadline (maximum 59.6 s and 119.9 s). On M, a 10 s deadline gives the M1pL plan on all 30 instances (+0.000%).

**Correctness under `loss`:** fuzz modes now include `loss` (see `results/engine_tests.json`).
Brute force on 382 tiny instances: 369 optimal without the exact stage and 381 with it. All 236
`exact_loss` claims are true. All loss lower bounds are valid. Determinism is identical. The light
path (`brute 400 exact light`, and the fuzz modes with `portfolio=False`, with and without a
deadline) gives the same counts: 382/382 under `lex`, 381/382 under `loss`.

**Defects found and fixed by this work:**

10. **The solver could return the warm start instead of its optimum.** Brute force, seed 50147: HiGHS
    1.16 reported an optimal objective of 33,155 but returned the warm-start vector, whose objective is
    42,869. `milp.solve` now checks the objective of the returned vector. On a mismatch it solves the
    level again without the warm start, on a fresh model with the same level cuts, and records
    `warm_start_mismatch`. The reported `obj` is now always that of the returned vector. Re-checking
    every stored M1p, M1pL, M1 and ENGX run found no affected result.
11. **The Lagrangian L1 bound was invalid under `loss`** (101 of 382 instances). The candidates are
    pruned under the active key, which can drop the lost-sales staircase. Under `loss` the engine now
    reports no L1 bound.
12. **The MILP relaxes FEFO selling.** It may withhold sales. Under `loss` that pays only where
    carry-over credit (half the unit cost) exceeds the retail price. The model then becomes a
    relaxation: its bound stays valid, but its plan need not be optimal. This is the one remaining
    brute-force miss, seed 50094. Such runs are flagged `model_relaxed` and never counted as proven.
    No M or C fixture has such a product.

## Shadow validation on a synthetic store (2026-12-14)

**All data here is synthetic.** `shadow.py` builds a store and its true demand, then replays 12
weekly purchasing reviews after 182 days of history. It answers a question the fixtures above
cannot: what happens when the engine plans from a forecast and its orders then meet demand it did
not know.

- **Store.** 40 products in four categories with typical values: dairy (shelf life 10–21 days,
  margin 10–18%, no salvage), dry grocery (180–540 days, 8–15%, 30% recovered on expiry), personal
  care (1–2 years, 25–40%, 30%), and OTC (1–3 years, 15–25%, 50%). Four suppliers: two fresh (lead
  1–2 days) and two dry (lead 3–5 days, payment terms, minimum order values). Offers have pack
  sizes, MOQs, price tiers and bonus units.
- **True demand.** Weekday pattern, a yearly trend of up to ±20%, and 1–2 unannounced promotion
  weeks at 1.6–2.5×. Demand is over-dispersed (negative binomial), and intermittent for personal care
  and OTC. One delivery in five is 3 days late. Every method sees the same demand and the same late
  deliveries.
- **Each review.** A simple forecaster (weekday profile × 4-week level, with low/base/high spread
  taken from the last 12 weekly totals) builds the planning instance from the past only. Stock in
  transit is shown as stock on hand. The method plans one order, and the evaluator and the
  independent validator check it. The week is then simulated day by day by `shadow.py`'s own code,
  not the engine's model: arrivals, FEFO selling, expiry with salvage, lost sales, and a holding
  cost of 25% a year on stock at cost.
- **Profit** = revenue + salvage − purchases − holding cost + change in stock value at cost. Fill
  targets for the report: A items (top 20% by revenue) 97%, B 95%, C 90%.

Results over 20 stores, objective `loss`, compared with H1 (the manager rule) planning 14 days
(`results/shadow.txt`):

| Loose budget | Profit vs H1 (median) | Stores better | Net waste (cost − salvage) | Lost margin | Fill rate | Products below fill target |
|---|---|---|---|---|---|---|
| H1, 14-day plan | 0 | – | 650 k | 159 k | 0.955 | 354 |
| ENGFL, 14-day plan | +5.2% | 18/20 | 224 k | 322 k | 0.914 | 598 |
| ENGFL, 14 days, lost sales × 2 | +4.0% | 20/20 | 605 k | 119 k | 0.971 | 263 |
| **ENGFL, 28-day plan** | **+14.0%** | **19/20** | **274 k** | **93 k** | **0.978** | **168** |
| B3L, 28-day plan | +13.7% | 19/20 | 274 k | 94 k | 0.977 | 173 |
| H1, 28-day plan | −14.0% | 3/20 | 1,218 k | 48 k | 0.985 | 104 |

Money is in EGP, summed over 20 stores and 12 weeks. With a tight budget (1.0× instead of 1.5× the
forecast weekly cost), ENGFL with a 28-day plan is +14.0% against H1 (19/20 stores), with fill 0.964
against 0.937. No plan in any run broke a hard limit, and none was refused. Planning takes 3 s
median per review (at most 7.3 s).

What this shows:

1. **The planning horizon matters more than the method.** With a 14-day plan and weekly reviews,
   the engine cut waste by two thirds but under-bought slow, long-life items: over the 20 stores the
   OTC fill rate was 0.67 for ENGFL against 0.84 for H1, and personal care 0.83 against 0.91 (the
   report's fill by category). The model values stock left at the end of the plan at half its cost, for at
   most 30 days of demand, so a short plan makes stock carried into next week look almost
   worthless. A 28-day plan fixes most of this: profit +14%, waste −58%, and a higher fill rate than
   H1 (OTC 0.90, personal care 0.98). 21 days gives +13.1% (fill 0.968) and 42 days +12.7% (more holding cost).
2. **The service knob is not needed at 28 days.** Valuing lost sales at 2× retail helps the 14-day
   plan, but at 28 days it over-buys (−7.6%).
3. **The engine adds little over greedy here.** ENGFL beats B3L by 0.3–0.7 points of profit; both
   are far ahead of H1.
4. **H1 does not improve with a longer plan.** At 28 days it buys 28 days of everything and doubles
   waste.

Limits: the store, its demand and the forecaster are invented. Customers who leave after a stockout
are not modelled. Showing stock in transit as stock on hand is an approximation. Only 40-product
stores were run. A pilot on real history is still needed before this says anything about a real
store.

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

**Under the `loss` objective (now the default):** greedy B3L is the simplest competitive method. In
about 2 s on C, its median total loss is +0.10% above M1pL in sample. ENGL adds the guard and the
portfolio and brings that to +0.03%. The light path ENGFL (no HS, exact stage instead) brings it to
+0.002% with 0.5 GB instead of 2.2 GB and at most 158 s on C; it is the recommended configuration
where HiGHS is available.
Out of sample, all three cut total loss by 6.5–7.1% against the manager rule on M and C.

**For weekly ordering, plan 28 days ahead.** In the synthetic shadow run, a 14-day plan under-buys
slow, long-life items. A 28-day plan gives +14% profit against the manager rule, 58% less net
waste than it, and a higher fill rate.

## Limitations

- **Synthetic data only.** Nothing here has seen real demand, real supplier terms or a till.
- **Weak certificate without the exact stage.** The Lagrangian L1 lower bound is valid but weak
  (median gap 52% on M, 25% on C). Only the exact stage gives tight gaps (≤ 0.0001% on M).
- **C-scale MILP.** M1p reaches its time limit on 29/30 instances at 300 s per level. Its L1 gap is
  small (≤ 0.08%), but L2 and L3 are not proven.
- **Objective weights.** The owner delegated the objective question on 2026-12-14, and the default
  is now `loss` (see above). Its weights are the retail price for lost sales and the unit cost for
  waste, on synthetic data. Real margins, salvage values and any minimum service level are owner
  inputs before pilot use. A service floor (for example a cap on stockout days) is not modelled.
- **End-of-plan valuation.** Stock left at the end of the plan is credited at half its cost, for at
  most 30 days of demand. That is conservative for long-life goods, and it is why a 14-day plan
  under-buys them when it is used for weekly ordering. The shadow run works around this with a
  28-day plan; changing the valuation itself is a formulation decision.
- **Scope of brute-force proof.** Brute-force optimality covers only tiny (2×2) instances.
