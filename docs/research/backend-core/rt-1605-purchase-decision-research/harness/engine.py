"""RT-1605 hardened decision engine (research-local).

decide(instance, deadline_s) -> {"status": "REFUSED"|"PLAN", "plan", "certificate", "source", ...}

Hardening:
  * shared refusal check; a refused instance never yields a plan;
  * pool: B0 (empty plan) -> B3 -> B2p (with repair) -> LS (fast local search) -> HS (deterministic
    mode only) -> M1p (exact_stage only, warm-started from the best plan); the best plan that passes
    the final guard is returned;
  * anytime mode (deadline_s set): HS is skipped; the deadline is checked between products and
    between local-search rounds; a feasible incumbent (B3) exists within seconds;
  * any unexpected error in a search stage keeps the plans built so far and goes to the guard;
  * final guard: evaluator hard-violation check and the independent validator must both pass,
    otherwise fall back to the next candidate plan, ultimately the empty plan (always feasible);
  * certificate (objective "lex"): a valid lower bound on expected lost-sales value (level 1) from
    a Lagrangian relaxation of the budget (weak on its own: median gap about 50% on M), tightened by
    the HiGHS bound when exact_stage runs; exact_* flags are set only when proven for the returned plan;
  * certificate (objective "loss"): exact_loss when the per-product loss minima over full domains fit
    every shared limit; with exact_stage, the HiGHS lower bound on total loss and the relative gap.
"""
import itertools, time
from fractions import Fraction
from core import Model, Refused, evaluate, plan_to_json, LEAD
import methods as M
import validator

FULL_LIMIT = M.FULL_LIMIT


def _coarse_points(m, pid, sid):
    """Small per-pair set used to combine suppliers when the full space is large."""
    o = m.offers[(pid, sid)]
    n, xb = o["mult"], m.xbar[(pid, sid)]
    lo = n * (-(-max(o["moq"], n) // n))
    pre = m.prefix[(pid, "base")]
    oh = sum(l["qty"] for l in m.prod[pid]["lots"])
    pts = {0}
    for l in LEAD:
        a = m.arrival(sid, l)
        if a >= m.T:
            continue
        end = min(a + o["life"] - 1, m.T - 1)
        for v in (pre[end + 1] - pre[a], max(0, pre[end + 1] - oh)):
            v = n * (-(-max(v, lo) // n))
            if v <= xb:
                pts.add(v)
    for frac in (Fraction(1, 4), Fraction(1, 2), Fraction(3, 4)):
        v = int(n * (-(-max(int(xb * frac), lo) // n)))
        if v <= xb:
            pts.add(v)
    return sorted(pts)


def candidates_fast(m, pid, max_vectors=4000):
    sids = m.poffers[pid]
    size = 1
    for s in sids:
        size *= m.domain_size(pid, s)
    if size <= FULL_LIMIT:
        vecs = itertools.product(*[m.domain(pid, s) for s in sids])
        full = True
    else:
        full = False
        red = [M.reduced_domain(m, pid, s) for s in sids]
        rsize = 1
        for d in red:
            rsize *= len(d)
        if rsize <= max_vectors:
            vecs = itertools.product(*red)
        else:
            coarse = [_coarse_points(m, pid, s) for s in sids]
            vs = set(itertools.product(*coarse))
            for k, s in enumerate(sids):  # every single-supplier vector on the reduced grid
                for x in red[k]:
                    v = [0] * len(sids); v[k] = x
                    vs.add(tuple(v))
            vecs = sorted(vs)
    cands = []
    for vec in vecs:
        xs = {s: x for s, x in zip(sids, vec) if x > 0}
        cands.append((xs, m.product_outcome(pid, xs)))
    # always include the all-X̄ vector (level-1 bound anchor)
    xs = {s: m.xbar[(pid, s)] for s in sids if m.xbar[(pid, s)] >= max(1, m.offers[(pid, s)]["moq"])}
    cands.append((xs, m.product_outcome(pid, xs)))
    return cands, full


def l1_lower_bound(m, cands_by, full_by):
    """max over lambda>=0 of  sum_full min_c(u20 + lambda*outlay) + sum_reduced u20(all X̄) - lambda*B.
    Valid for every lambda >= 0 (relaxes cash and supplier minimums; for reduced products uses
    u20 >= u20(all X̄) and outlay >= 0, since more stock never increases FEFO lost sales).
    lambda is searched in floats; the bound is then evaluated exactly at the chosen lambda."""
    anchor = {pid: min(po["u20"] for xs, po in cands_by[pid]) for pid in m.pids}
    pts = {pid: [(po["u20"], po["outlay"]) for xs, po in cands_by[pid]] for pid in m.pids if full_by[pid]}
    const = sum(anchor[pid] for pid in m.pids if not full_by[pid])

    def val(lam, exact=False):
        tot = const - lam * m.B
        for v in pts.values():
            tot += min(u + lam * o for u, o in v)
        return tot
    lo, hi = 0.0, 1.0
    while val(hi) > val(hi / 2) and hi < 1e12:
        hi *= 2
    for _ in range(100):
        a, b = lo + (hi - lo) / 3, hi - (hi - lo) / 3
        if val(a) < val(b):
            lo = a
        else:
            hi = b
    best = Fraction(0)
    for lam in (Fraction(0), Fraction(lo).limit_denominator(10 ** 6)):
        best = max(best, val(lam))
    return max(best, 0)


def _milp_available():
    try:
        import milp  # noqa: F401  (needs highspy)
        return True
    except ImportError:
        return False


def _feasible(m, plan_by):
    return m.shared_ok(M.sup_out_of(m, plan_by))


# RT-1605 objective decision (2026-12-14): the default is "loss". Set "lex" to restore lost sales
# strictly first; that is the only change needed to reverse the decision.
DEFAULT_OBJECTIVE = "loss"


def decide(inst, deadline_s=None, max_vectors=4000, validate=True, exact_stage=False, mip_time=60.0,
           objective=None, portfolio=True):
    """deadline_s=None: deterministic mode (fixed work, same plan on every run and machine).
    deadline_s=<seconds>: anytime mode; cooperative deadline checked between products and rounds.
    objective: "loss" (minimum expected total economic loss = lost-sales value + waste value + net
    cost) or "lex" (lost sales strictly first, then waste, then net cost). None: DEFAULT_OBJECTIVE.
    portfolio=False: light path. With exact_stage and HiGHS available, the engine skips HS (its full
    candidate grids dominate memory on large instances) and the pairwise local-search rounds (up to
    254 s on C2012), and the MILP does that improvement instead, in both modes (anytime mode never
    runs HS). Without the exact stage, portfolio=False changes nothing."""
    objective = DEFAULT_OBJECTIVE if objective is None else objective
    if objective not in M.OBJECTIVES:
        return {"status": "REFUSED", "reason": "BAD_OBJECTIVE"}
    with M.objective(objective):
        r = _decide(inst, deadline_s, max_vectors, validate, exact_stage, mip_time, portfolio)
    if r["status"] == "PLAN":
        r["objective"] = objective
    return r


def _decide(inst, deadline_s, max_vectors, validate, exact_stage, mip_time, portfolio=True):
    t0 = time.time()
    if deadline_s is None:
        left = lambda: float("inf")
        deadline_s = float("inf")
    else:
        left = lambda: deadline_s - (time.time() - t0)
    try:
        m = Model(inst)
    except Refused as e:
        return {"status": "REFUSED", "reason": e.code}
    pool = [("B0", {pid: {} for pid in m.pids})]
    info = {}
    try:
        _search(m, pool, info, left, deadline_s, max_vectors, exact_stage, mip_time, portfolio)
    except Exception as e:  # fail closed: keep what was built, the final guard still decides
        info["stage_error"] = f"{type(e).__name__}: {e}"[:300]
    return _final(inst, m, pool, info, validate, t0)


def _search(m, pool, info, left, deadline_s, max_vectors, exact_stage, mip_time, portfolio=True):
    g, _ = M.b3(m)
    pool.append(("B3", M.by_prod(m, g)))
    cands_by, full_by = {}, {}
    complete = True
    for pid in m.pids:
        if deadline_s != float("inf") and left() < deadline_s * 0.4:
            complete = False
            break
        c, full = candidates_fast(m, pid, max_vectors)
        cands_by[pid] = M.prune(c)
        full_by[pid] = full
    info["candidates_complete"] = complete
    if complete:
        cur = {pid: min(cands_by[pid], key=lambda c: M.lex(c[1]))[0] for pid in m.pids}
        if _feasible(m, cur):
            if all(full_by.values()):
                # per-product lexicographic minima over full domains that also fit every shared limit:
                # the global lexicographic optimum; remember its key, not just a flag
                info["exact_key"] = M.tot_lex(m, cur)
            pool.append(("B2p", dict(cur)))
        else:
            cur = M.repair_and_fill(m, cur, cands_by)
            if _feasible(m, cur):
                pool.append(("B2p", dict(cur)))
        # local search from the best feasible start, bounded by the deadline
        start = min((p for n, p in pool if _feasible(m, p)), key=lambda p: M.tot_lex(m, p))
        cur = dict(start)
        # light path: the exact stage replaces HS and the pairwise rounds (in anytime mode too, so
        # the MILP gets the time the pairwise rounds would use)
        light = not portfolio and exact_stage and _milp_available()
        for _ in range(200):
            if left() < 2:
                break
            prev = M.tot_lex(m, cur)
            cur, so, po = M.improve(m, cur, cands_by, rounds=20)
            if not light:
                cur = _pair_round(m, cur, cands_by, left)
            if not M.tot_lex(m, cur) < prev:
                break
        if _feasible(m, cur):
            pool.append(("LS", cur))
        if deadline_s == float("inf") and not light:
            # deterministic mode: also run the full portfolio heuristic HS (full reduced-grid
            # candidates). The fast path above misses per-product waste/cost minima on large
            # loose instances (C2016-C2030: +0.9 to +4.0 M EGP net cost vs HS).
            p, _ = M.hs(m)
            pool.append(("HS", M.by_prod(m, p)))
        if M.OBJECTIVE == "lex":
            # the Lagrangian bound needs the lost-sales staircase; candidates pruned under the loss
            # key can drop it (brute force: 101 invalid bounds of 382), so loss mode reports none
            info["l1_lower_bound_20"] = l1_lower_bound(m, cands_by, full_by)
    if exact_stage and complete and left() > 2:
        try:
            import milp
            warm = M.flatten(min((p for n, p in pool if _feasible(m, p)), key=lambda p: M.tot_lex(m, p)))
            mplan, minfo = milp.solve(m, daily=False, warm_plan=warm, time_limit=mip_time,
                                      deadline=None if deadline_s == float("inf") else time.time() + left() - 1,
                                      objective=M.OBJECTIVE)
            info["milp"] = {k: v for k, v in minfo.items() if k != "levels"}
            info["milp_levels"] = minfo["levels"]
            if mplan is not None:
                pool.append(("M1p", M.by_prod(m, mplan)))
                b1 = minfo["levels"][0].get("bound") if minfo["levels"] and M.OBJECTIVE == "lex" else None
                if b1 is not None:
                    lb = int(b1 - 1e-6 * max(1.0, abs(b1)))  # floor with a safety margin
                    info["l1_lower_bound_20"] = max(info.get("l1_lower_bound_20", 0), lb)
                info["milp_l1_l2_proven"] = (M.OBJECTIVE == "lex" and len(minfo["levels"]) >= 2
                                             and not minfo.get("lex_incomplete")
                                             and all(l["status"] == "Optimal" for l in minfo["levels"][:2]))
                if M.OBJECTIVE == "loss" and minfo["levels"] and not minfo.get("lex_incomplete"):
                    # HiGHS dual bound on 20 x total economic loss. The model relaxes FEFO selling,
                    # so this is a valid lower bound even where the model is not tight
                    lb = minfo["levels"][0].get("bound")
                    if lb is not None:  # floating-point bound: lower it by a safety margin
                        info["loss_lower_bound_20"] = lb - 1e-6 * max(1.0, abs(lb))
        except ImportError:
            info["milp"] = "unavailable"


def _final(inst, m, pool, info, validate, t0):
    # final guard, best first; a candidate whose check raises is skipped, never returned
    def key(np_):
        try:
            return (0, M.tot_lex(m, np_[1]))
        except Exception:
            return (1,)
    ranked = sorted(pool, key=key)
    for name, pb in ranked:
        try:
            plan = M.flatten(pb)
            ev = evaluate(m, plan)
            if ev["violations"]:
                continue
            if validate:
                v = validator.validate(inst, plan_to_json(plan), ev)
                if v["status"] != "PASS":
                    continue
        except Exception as e:
            info.setdefault("guard_errors", []).append(f"{name}: {type(e).__name__}")
            continue
        cert = {"objective": M.OBJECTIVE}
        if M.OBJECTIVE == "loss":
            cert["exact_loss"] = "exact_key" in info and M.tot_lex(m, pb) == info["exact_key"]
            if info.get("loss_lower_bound_20") is not None:
                tot20 = ev["u20"] + ev["w20"] + 20 * Fraction(ev["cost"])
                lb = Fraction(info["loss_lower_bound_20"])
                cert["loss_lower_bound"] = float(lb / 20)
                cert["loss_gap_abs"] = float((tot20 - lb) / 20)
                # relative gap is undefined when the plan's total loss is 0 and the bound is below it
                cert["loss_gap_rel"] = (float((tot20 - lb) / abs(tot20)) if tot20 else
                                        (0.0 if lb >= 0 else None))
        elif "l1_lower_bound_20" in info:
            lb = info["l1_lower_bound_20"]
            cert = {"objective": M.OBJECTIVE, "EUv": ev["EUv"], "EUv_lower_bound": str(Fraction(lb) / 20),
                    "EUv_gap_abs": str(Fraction(ev["u20"] - lb) / 20),
                    "EUv_gap_rel": (float(Fraction(ev["u20"] - lb) / ev["u20"]) if ev["u20"] else 0.0),
                    "exact_L1": ev["u20"] == lb,
                    "exact_L1_L2": bool(info.get("milp_l1_l2_proven") and name == "M1p"),
                    "exact_lex": "exact_key" in info and M.tot_lex(m, pb) == info["exact_key"]}
            cert["exact_L1_L2"] = cert["exact_L1_L2"] or cert["exact_lex"]
        out_info = {k: v for k, v in info.items() if k != "exact_key"}
        out_info["exact"] = "exact_key" in info
        return {"status": "PLAN", "source": name, "plan": plan_to_json(plan), "eval": {k: v for k, v in ev.items() if k != "per_product"},
                "certificate": cert, "info": out_info, "wall_s": round(time.time() - t0, 2)}
    # fail closed: no plan passed both guards (should not happen for an accepted instance)
    return {"status": "NO_SAFE_PLAN", "info": info, "wall_s": round(time.time() - t0, 2)}


def _pair_round(m, cur, cands_by, left):
    po = {pid: m.product_outcome(pid, cur[pid]) for pid in m.pids}
    so = M.sup_out_of(m, cur)
    fr_by = {pid: M.frontier(cands_by[pid]) for pid in m.pids}
    ups = []
    for pid in m.pids:
        oldL = M.lex(po[pid])
        for xs, p2c in cands_by[pid]:
            d = M._ldiff(M.lex(p2c), oldL)
            if d < (0, 0, 0):
                ups.append((d, pid, xs))
    ups.sort(key=lambda u: u[0])
    best = None
    for d_i, pid, xs in ups[:150]:
        if left() < 2:
            break
        so_i = M._move(m, so, pid, cur[pid], xs)
        for pj in m.pids:
            if pj == pid:
                continue
            oj = M.lex(po[pj])
            for xj, pjc in fr_by[pj]:
                if pjc["outlay"] >= po[pj]["outlay"]:
                    break
                tot = M._ladd(d_i, M._ldiff(M.lex(pjc), oj))
                if not tot < (0, 0, 0) or (best is not None and not tot < best[0]):
                    continue
                if m.shared_ok(M._move(m, so_i, pj, cur[pj], xj)):
                    best = (tot, pid, xs, pj, xj)
    if best is None:
        return cur
    cur = dict(cur)
    _, pid, xs, pj, xj = best
    cur[pid], cur[pj] = xs, xj
    return cur
