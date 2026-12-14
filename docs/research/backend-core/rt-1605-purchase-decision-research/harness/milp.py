"""RT-1605 MILP: lexicographic three-level model, HiGHS 1.16.

daily=True  -> per-lot, per-day sales variables (v2 M1 granularity).
daily=False -> M1': event-interval aggregation (exact: the lot set is constant inside an interval,
               so interval demand totals carry the same feasible sales), plus optional warm start.
Stock balance is the cumulative form: sales of a lot over its window <= its quantity.
"""
import time
from fractions import Fraction
import highspy
import numpy as np
from core import LEAD

INF = highspy.kHighsInf


class Builder:
    def __init__(self):
        self.lb, self.ub, self.integ, self.names = [], [], [], []
        self.rows = []  # (lo, hi, {col: coef})

    def var(self, lb, ub, integer=False, name=""):
        self.lb.append(lb); self.ub.append(ub); self.integ.append(1 if integer else 0)
        self.names.append(name)
        return len(self.lb) - 1

    def row(self, lo, hi, coefs):
        self.rows.append((lo, hi, coefs))


def _events(m, lots, T):
    ev = {0, T}
    for a, e in lots:
        if 0 < a < T:
            ev.add(a)
        if 0 < e + 1 < T:
            ev.add(e + 1)
    return sorted(ev)


def build(m, daily=False):
    T = m.T
    b = Builder()
    V = {}  # structural handles
    pair = {}
    for (pid, sid), o in m.offers.items():
        xb = m.xbar[(pid, sid)]
        n, M = o["mult"], o["moq"]
        lo = n * (-(-max(M, n) // n))
        if xb < lo:
            continue
        d = {}
        d["x"] = b.var(0, xb, False, f"x|{pid}|{sid}")
        d["m"] = b.var(0, xb // n, True)
        d["o"] = b.var(0, 1, True)
        b.row(0, 0, {d["x"]: 1, d["m"]: -n})
        b.row(-INF, 0, {d["x"]: 1, d["o"]: -xb})
        b.row(0, INF, {d["x"]: 1, d["o"]: -lo})
        tiers = [t for t in o["tiers"] if t["b"] <= xb]
        if len(tiers) == 1:
            d["P"] = {d["x"]: tiers[0]["price"]}
            d["seg"] = []
        else:
            segs = []
            P = {}
            ys = {d["o"]: -1}
            xsum = {d["x"]: 1}
            for k, t in enumerate(tiers):
                lo_k = max(t["b"], lo)
                hi_k = (tiers[k + 1]["b"] - 1) if k + 1 < len(tiers) else xb
                hi_k = min(hi_k, xb)
                if hi_k < lo_k:
                    continue
                xk = b.var(0, hi_k, False)
                yk = b.var(0, 1, True)
                b.row(0, INF, {xk: 1, yk: -lo_k})
                b.row(-INF, 0, {xk: 1, yk: -hi_k})
                ys[yk] = 1
                xsum[xk] = -1
                P[xk] = t["price"]
                segs.append((xk, yk, lo_k, hi_k, t["price"]))
            b.row(0, 0, ys)
            b.row(0, 0, xsum)
            d["P"] = P
            d["seg"] = segs
        bo = o["bonus"]
        if bo and bo.get("beta"):
            be = bo["beta"]
            d["w"] = b.var(0, xb // be, True)
            b.row(0, INF, {d["x"]: 1, d["w"]: -be})
            b.row(-INF, be - 1, {d["x"]: 1, d["w"]: -be})
            d["phi"] = bo["phi"]
        pair[(pid, sid)] = d
    z = {}
    for s in m.sids:
        if m.sup[s]["V"] > 0:
            z[s] = b.var(0, 1, True)
    for (pid, sid), d in pair.items():
        if sid in z:
            b.row(-INF, 0, {d["o"]: 1, z[sid]: -1})
    supP = {s: {} for s in m.sids}
    for (pid, sid), d in pair.items():
        for c, v in d["P"].items():
            supP[sid][c] = supP[sid].get(c, 0) + v
    for s in z:
        coefs = dict(supP[s]); coefs[z[s]] = -m.sup[s]["V"]
        b.row(0, INF, coefs)
        cz = {d["o"]: 1 for (pid, sid), d in pair.items() if sid == s}
        cz[z[s]] = -1
        b.row(0, INF, cz)
    allP = {}
    for s in m.sids:
        for c, v in supP[s].items():
            allP[c] = allP.get(c, 0) + v
    b.row(-INF, m.B, allP)
    for l in LEAD:
        days = sorted(set(m.pay_day(s, l) for s in m.sids))
        for t in days:
            coefs = {}
            for s in m.sids:
                if m.pay_day(s, l) <= t:
                    for c, v in supP[s].items():
                        coefs[c] = coefs.get(c, 0) + v
            if coefs:
                b.row(-INF, float(m.K(t)), coefs)
    # second stage
    obj1, obj2, obj3 = {}, {}, {}
    const1 = const2 = 0
    for c, v in allP.items():
        obj3[c] = obj3.get(c, 0) + v
    recourse = []  # for warm start: per (pid, scen) structure
    for pid in m.pids:
        p = m.prod[pid]
        rho, kap = p["retail"], m.kappa[pid]
        cap = m.dbar30[pid]
        for d_, l_, w in m.scen:
            pre = m.prefix[(pid, d_)]
            # lots: (arrival, exp, qty_const, qty_var{col:coef}, key, is_new)
            lots = []
            for j, lt in enumerate(p["lots"]):
                if lt["qty"] > 0:
                    lots.append((0, lt["exp"], lt["qty"], {}, (0, j, 0), False))
            for sid in m.poffers[pid]:
                if (pid, sid) not in pair:
                    continue
                dd = pair[(pid, sid)]
                o = m.offers[(pid, sid)]
                a = m.arrival(sid, l_)
                si = m.sids.index(sid)
                lots.append((a, a + o["life"] - 1, 0, {dd["x"]: 1}, (1, si, 0), True))
                if "w" in dd:
                    lots.append((a, a + o["bonus"]["life_free"] - 1, 0, {dd["w"]: dd["phi"]}, (1, si, 1), True))
            if daily:
                ev = list(range(T + 1))
            else:
                ev = _events(m, [(a, e) for a, e, *_ in lots], T)
            const1 += w * rho * pre[T]
            ivs = list(zip(ev, ev[1:]))
            int_rows = [dict() for _ in ivs]
            lot_cols = []
            sc_terms = {}
            sc_const = 0
            for li, (a, e, qc, qv, key, new) in enumerate(lots):
                cols = []
                for k, (t0, t1) in enumerate(ivs):
                    if a <= t0 and e >= t1 - 1:
                        D = pre[t1] - pre[t0]
                        if D <= 0:
                            continue
                        v = b.var(0, D)
                        cols.append((k, v))
                        int_rows[k][v] = 1
                        obj1[v] = obj1.get(v, 0) - w * rho
                lot_cols.append(cols)
                if cols or qv:
                    coefs = {v: 1 for k, v in cols}
                    for c, cf in qv.items():
                        coefs[c] = coefs.get(c, 0) - cf
                    if cols:
                        b.row(-INF, qc, coefs)
                waste = (e <= T - 1) or (e + 1 - T <= 13)
                if waste:
                    # W contribution: qty - sold
                    const2 += w * kap * qc
                    for c, cf in qv.items():
                        obj2[c] = obj2.get(c, 0) + w * kap * cf
                    for k, v in cols:
                        obj2[v] = obj2.get(v, 0) - w * kap
                else:
                    sc_const += qc
                    for c, cf in qv.items():
                        sc_terms[c] = sc_terms.get(c, 0) - cf
                    for k, v in cols:
                        sc_terms[v] = sc_terms.get(v, 0) + 1
            for k, (t0, t1) in enumerate(ivs):
                if int_rows[k]:
                    b.row(-INF, pre[t1] - pre[t0], int_rows[k])
            cr = None
            if sc_terms or sc_const:
                cr = b.var(0, float(cap))
                coefs = dict(sc_terms); coefs[cr] = coefs.get(cr, 0) + 1
                b.row(-INF, sc_const, coefs)  # cr <= SC
                obj3[cr] = obj3.get(cr, 0) - float(Fraction(w, 20) * Fraction(kap, 2))
            recourse.append((pid, d_, l_, lots, ev, lot_cols, cr))
    V.update(pair=pair, z=z, obj=(obj1, obj2, obj3), const=(const1, const2), recourse=recourse)
    return b, V


def to_highs(b, threads=1):
    h = highspy.Highs()
    h.setOptionValue("output_flag", False)
    h.setOptionValue("threads", threads)
    h.setOptionValue("random_seed", 0)
    h.setOptionValue("mip_detect_symmetry", True)
    lp = highspy.HighsLp()
    nc = len(b.lb)
    lp.num_col_ = nc
    lp.col_cost_ = np.zeros(nc)
    lp.col_lower_ = np.array(b.lb, dtype=float)
    lp.col_upper_ = np.array(b.ub, dtype=float)
    lp.integrality_ = [highspy.HighsVarType.kInteger if i else highspy.HighsVarType.kContinuous for i in b.integ]
    starts, idx, val = [0], [], []
    lo, hi = [], []
    for r_lo, r_hi, coefs in b.rows:
        for c, v in coefs.items():
            idx.append(c); val.append(float(v))
        starts.append(len(idx))
        lo.append(r_lo); hi.append(r_hi)
    lp.num_row_ = len(b.rows)
    lp.row_lower_ = np.array(lo, dtype=float)
    lp.row_upper_ = np.array(hi, dtype=float)
    lp.a_matrix_.format_ = highspy.MatrixFormat.kRowwise
    lp.a_matrix_.start_ = np.array(starts, dtype=np.int32)
    lp.a_matrix_.index_ = np.array(idx, dtype=np.int32)
    lp.a_matrix_.value_ = np.array(val, dtype=float)
    lp.a_matrix_.num_col_ = nc
    lp.a_matrix_.num_row_ = len(b.rows)
    h.passModel(lp)
    return h


def warm_vector(m, b, V, plan):
    """Full feasible column vector for a plan: FEFO allocation on the model's own intervals."""
    x = np.array(b.lb, dtype=float) * 0.0
    for (pid, sid), d in V["pair"].items():
        q = plan.get((pid, sid), 0)
        o = m.offers[(pid, sid)]
        x[d["x"]] = q
        x[d["m"]] = q // o["mult"]
        x[d["o"]] = 1 if q > 0 else 0
        for xk, yk, lo_k, hi_k, pr in d["seg"]:
            on = q > 0 and lo_k <= q <= hi_k
            x[xk] = q if on else 0
            x[yk] = 1 if on else 0
        if "w" in d:
            x[d["w"]] = q // m.offers[(pid, sid)]["bonus"]["beta"]
    so = m.plan_outlays(plan)
    for s, zc in V["z"].items():
        x[zc] = 1 if so[s] > 0 else 0
    for pid, d_, l_, lots, ev, lot_cols, cr in V["recourse"]:
        pre = m.prefix[(pid, d_)]
        qty = []
        for a, e, qc, qv, key, new in lots:
            qty.append(qc + sum(cf * x[c] for c, cf in qv.items()))
        rem = list(qty)
        order = sorted(range(len(lots)), key=lambda j: (lots[j][1], lots[j][4]))
        colmap = [dict(cols) for cols in lot_cols]
        for k, (t0, t1) in enumerate(zip(ev, ev[1:])):
            D = pre[t1] - pre[t0]
            for j in order:
                if D <= 0:
                    break
                if k in colmap[j] and rem[j] > 0:
                    s_ = min(rem[j], D)
                    x[colmap[j][k]] = s_
                    rem[j] -= s_
                    D -= s_
        if cr is not None:
            sc = 0
            T = m.T
            for j, (a, e, qc, qv, key, new) in enumerate(lots):
                if not ((e <= T - 1) or (e + 1 - T <= 13)):
                    sc += rem[j]
            x[cr] = min(float(sc), b.ub[cr])
    return x


def solve(m, daily=False, warm_plan=None, time_limit=300.0, gap0=True, l3_gap=1e-3, deadline=None,
          objective="lex", loss_gap=1e-4):
    """objective "lex": three levels (20 x lost-sales value, 20 x waste value, net cost), each fixed
    before the next. objective "loss": one level, 20 x (lost-sales value + waste value + net cost),
    solved to relative gap loss_gap."""
    t_build = time.time()
    if deadline is not None and deadline - t_build <= 0:  # anytime budget already spent: build nothing
        return None, {"levels": [], "no_plan": True, "lex_incomplete": True, "lex_incomplete_at": 1}
    b, V = build(m, daily=daily)
    if not b.lb:  # nothing to decide (no demand, no stock, no orderable quantity)
        return {}, {"cols": 0, "rows": len(b.rows), "ints": 0, "levels": [], "empty_model": True,
                    "build_s": round(time.time() - t_build, 2), "breach": False}
    h = to_highs(b)
    nint = sum(b.integ)
    info = {"cols": len(b.lb), "rows": len(b.rows), "ints": nint, "levels": [],
            "build_s": round(time.time() - t_build, 2)}
    obj1, obj2, obj3 = V["obj"]
    c1, c2 = V["const"]
    nc = len(b.lb)
    start = warm_vector(m, b, V, warm_plan) if warm_plan is not None else None
    cur = start
    cuts = []  # level cuts added so far, replayed if a level must be solved again
    if objective == "loss":
        comb = {}
        for o, f in ((obj1, 1), (obj2, 1), (obj3, 20)):
            for c, v in o.items():
                comb[c] = comb.get(c, 0) + f * v
        levels = ((comb, c1 + c2),)
    else:
        levels = ((obj1, c1), (obj2, c2), (obj3, 0))
    for lvl, (obj, const) in enumerate(levels):
        cost = np.zeros(nc)
        for c, v in obj.items():
            cost[c] = v
        h.changeColsCost(nc, np.arange(nc, dtype=np.int32), cost)
        # the level constant is the model's objective offset, so HiGHS measures its relative gap
        # (loss_gap, l3_gap) on the whole objective, and its objective and bound include it
        h.changeObjectiveOffset(float(const))
        tl = float(time_limit)
        if deadline is not None:
            tl = min(tl, deadline - time.time())
            if tl <= 0:  # cooperative anytime budget: keep what the completed levels proved
                info["lex_incomplete"] = True
                info["lex_incomplete_at"] = lvl + 1
                break
        h.setOptionValue("time_limit", tl)
        if objective == "loss":
            opts = {"mip_rel_gap": loss_gap, "mip_abs_gap": 1e-6}
        elif lvl < 2 and gap0:
            opts = {"mip_rel_gap": 0.0, "mip_abs_gap": 0.99}
        else:
            opts = {"mip_rel_gap": l3_gap, "mip_abs_gap": 1e-6}
        for k_, v_ in opts.items():
            h.setOptionValue(k_, v_)
        if cur is not None:
            sol = highspy.HighsSolution()
            sol.col_value = list(map(float, cur))
            sol.value_valid = True
            h.setSolution(sol)
        t0 = time.time()
        h.run()
        st = h.getModelStatus()
        inf = h.getInfo()
        has = inf.primal_solution_status == 2
        if has and cur is not None:
            # HiGHS 1.16 can report a better incumbent than the column vector it returns, which
            # is then the warm start (brute force, seed 50147). Never trust the report alone: if
            # the returned vector is worse than the reported objective, solve this level again
            # without the warm start on a fresh model carrying the same level cuts.
            got = float(np.dot(cost, np.array(h.getSolution().col_value))) + const
            if got > inf.objective_function_value + 1e-6 * max(1.0, abs(got)) + 0.5:
                info.setdefault("warm_start_mismatch", []).append(lvl + 1)
                h = to_highs(b)
                for cut in cuts:
                    h.addRow(*cut)
                h.changeColsCost(nc, np.arange(nc, dtype=np.int32), cost)
                h.changeObjectiveOffset(float(const))
                for k_, v_ in opts.items():
                    h.setOptionValue(k_, v_)
                # a fresh solver has no time limit: always give it what is left of this level's
                # budget, capped by the absolute deadline when there is one
                rest = tl - (time.time() - t0)
                if deadline is not None:
                    rest = min(rest, deadline - time.time())
                h.setOptionValue("time_limit", max(0.0, rest))
                h.run()
                st = h.getModelStatus()
                inf = h.getInfo()
                has = inf.primal_solution_status == 2
        dt = time.time() - t0
        lv = {"level": lvl + 1, "status": h.modelStatusToString(st), "time_s": round(dt, 2),
              "gap": inf.mip_gap, "nodes": int(inf.mip_node_count),
              "obj": inf.objective_function_value if has else None,
              # with no integer columns HiGHS solves an LP and mip_dual_bound is not its bound:
              # report the LP optimum only when proven optimal, otherwise no bound
              "bound": None if not has else inf.mip_dual_bound if nint else (
                  inf.objective_function_value if h.modelStatusToString(st) == "Optimal" else None)}
        info["levels"].append(lv)
        if not has:
            info["no_plan"] = True
            return None, info
        cur = np.array(h.getSolution().col_value)
        lv["obj"] = float(np.dot(cost, cur)) + const  # the objective of the vector actually returned
        if lvl < len(levels) - 1:
            zval = float(np.dot(cost, cur))
            idxs = [c for c, v in obj.items() if v != 0]
            cut = (-INF, zval + 0.5, len(idxs), np.array(idxs, dtype=np.int32),
                   np.array([obj[c] for c in idxs], dtype=float))
            cuts.append(cut)
            rs = h.addRow(*cut)
            if rs != highspy.HighsStatus.kOk:
                # the level cut was rejected: stop instead of presenting a later level as lexicographic
                info["lex_incomplete"] = True
                info["lex_incomplete_at"] = lvl + 2
                info["levels"][-1]["cut_status"] = str(rs)
                break
    if not info["levels"]:
        info["no_plan"] = True
        return None, info
    plan = {}
    for (pid, sid), d in V["pair"].items():
        q = int(round(cur[d["x"]]))
        if q > 0:
            plan[(pid, sid)] = q
    info["objective"] = objective
    # FEFO selling is relaxed in the model: sales may be withheld. Under objective "loss" that is
    # exploited where withholding pays (carry-over credit kappa/2 above retail), so the model is
    # then a relaxation: its bound stays valid but its plan need not be optimal
    info["model_relaxed"] = objective == "loss" and any(2 * m.prod[p]["retail"] < m.kappa[p] for p in m.pids)
    info["breach"] = bool(info.get("lex_incomplete")) or info["model_relaxed"] or len(info["levels"]) < len(levels) or \
        any(lv["status"] != "Optimal" for lv in info["levels"])
    return plan, info
