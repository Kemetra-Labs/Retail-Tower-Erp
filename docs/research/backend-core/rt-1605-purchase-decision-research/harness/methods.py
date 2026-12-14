"""RT-1605 deterministic methods: B0, B1, B2 (v2, kept to reproduce the defect), B2p (B2', fixed),
B3 (v2 greedy), H1 (manager coverage rule), HS (heuristic portfolio + local search)."""
import itertools
from fractions import Fraction
from core import LEAD

FULL_LIMIT = 20000

# Objective (RT-1605 decision of 2026-12-14). Every plan comparison goes through key3, a 3-tuple:
#   "lex"  : (20 E[lost-sales value], 20 E[waste value], net cost)  -- lost sales strictly first
#   "loss" : (20 E[total economic loss], 20 E[lost-sales value], 20 E[waste value])
#            total economic loss = lost-sales value + waste value + net cost; ties go to fewer lost sales
# Both keys are linear in (u20, w20, cost), so differences and sums of keys stay meaningful.
OBJECTIVES = ("lex", "loss")
OBJECTIVE = "lex"


class objective:
    """Context manager: run a block under one objective and restore the previous one."""

    def __init__(self, name):
        if name not in OBJECTIVES:
            raise ValueError(f"objective must be one of {OBJECTIVES}")
        self.name = name

    def __enter__(self):
        global OBJECTIVE
        self.prev, OBJECTIVE = OBJECTIVE, self.name
        return self

    def __exit__(self, *a):
        global OBJECTIVE
        OBJECTIVE = self.prev
        return False


def key3(u20, w20, cost):
    if OBJECTIVE == "loss":
        return (u20 + w20 + 20 * cost, u20, w20)
    return (u20, w20, cost)


def lex(po):
    return key3(po["u20"], po["w20"], po["cost"])


def tot_lex(m, plan_by_prod):
    u = w = 0
    c = Fraction(0)
    for pid, xs in plan_by_prod.items():
        po = m.product_outcome(pid, xs)
        u += po["u20"]; w += po["w20"]; c += po["cost"]
    return key3(u, w, c)


def flatten(plan_by_prod):
    return {(pid, s): x for pid, xs in plan_by_prod.items() for s, x in xs.items() if x > 0}


def sup_out_of(m, plan_by_prod):
    out = {s: 0 for s in m.sids}
    for pid, xs in plan_by_prod.items():
        for s, x in xs.items():
            if x:
                out[s] += m.price(pid, s, x)
    return out


# ---------------------------------------------------------------- B0, B1
def b0(m):
    return {}, {}


def b1(m):
    plan = {}
    for pid in m.pids:
        p = m.prod[pid]
        if not m.poffers[pid]:
            continue
        u = m.poffers[pid][0]
        oh = sum(l["qty"] for l in p["lots"])
        if oh > p["R"]:
            continue
        o = m.offers[(pid, u)]
        q = max(p["S"] - oh, 0)
        if q == 0:
            continue
        n = o["mult"]
        q = n * (-(-q // n))
        q = max(q, o["moq"])
        q = n * (-(-q // n))
        trial = dict(plan); trial[(pid, u)] = q
        so = m.plan_outlays(trial)
        if m.shared_ok(so, check_V=False):
            plan = trial
    so = m.plan_outlays(plan)
    bad = {s for s, v in so.items() if 0 < v < m.sup[s]["V"]}
    plan = {k: v for k, v in plan.items() if k[1] not in bad}
    return plan, {}


# ---------------------------------------------------------------- candidate enumeration (A1)
def reduced_domain(m, pid, sid):
    o = m.offers[(pid, sid)]
    n, M, xb = o["mult"], o["moq"], m.xbar[(pid, sid)]
    lo = n * (-(-max(M, n) // n))
    pts = {0, xb, M}
    for t in o["tiers"]:
        pts.add(t["b"])
    bo = o["bonus"]
    if bo and bo.get("beta"):
        for j in range(1, 51):
            pts.add(bo["beta"] * j)
    p = m.prod[pid]
    oh = sum(l["qty"] for l in p["lots"])
    T = m.T
    for d in ("low", "base", "high"):
        pre = m.prefix[(pid, d)]
        for l in LEAD:
            a = m.arrival(sid, l)
            if a >= T:
                continue
            end = min(a + o["life"] - 1, T - 1)
            dem = pre[end + 1] - pre[a]
            pts.add(dem)
            pts.add(max(0, dem - oh))
            pts.add(max(0, pre[end + 1] - oh))
    out = set()
    for v in pts:
        if v <= 0:
            out.add(0)
            continue
        up = n * (-(-v // n))
        for c in (up, up - n):
            if c >= lo and c <= xb:
                out.add(c)
            elif c > xb and xb >= lo:
                out.add(xb)
    return sorted(out)


def prune(cands):
    """Per supplier-support set, keep the (outlay, lex) staircase. Keeps the lex-best candidate."""
    groups = {}
    for c in cands:
        groups.setdefault(frozenset(c[0]), []).append(c)
    out = []
    for g in groups.values():
        out.extend(frontier(g))
    return out


def candidates(m, pid):
    sids = m.poffers[pid]
    size = 1
    for s in sids:
        size *= m.domain_size(pid, s)
    full = size <= FULL_LIMIT
    doms = [m.domain(pid, s) if full else reduced_domain(m, pid, s) for s in sids]
    cands = []
    for vec in itertools.product(*doms):
        xs = {s: x for s, x in zip(sids, vec) if x > 0}
        cands.append((xs, m.product_outcome(pid, xs)))
    return cands, full


# ---------------------------------------------------------------- B2 (v2, unchanged rule)
def b2(m):
    best, info = {}, {"reduced": []}
    for pid in m.pids:
        cands, full = candidates(m, pid)
        if not full:
            info["reduced"].append(pid)
        xs, po = min(cands, key=lambda c: lex(c[1]))
        best[pid] = xs
    while not m.shared_ok(sup_out_of(m, best)):
        opts = []
        for pid in m.pids:
            if not best[pid]:
                continue
            trial = dict(best); trial[pid] = {}
            opts.append((tot_lex(m, trial), pid))
        if not opts:
            break
        _, pid = min(opts)
        best[pid] = {}
    info["exact_claim"] = False
    return flatten(best), info


# ---------------------------------------------------------------- B2' (fixed)
def frontier(cands):
    """Lower-left staircase of (outlay, lex): sorted by outlay, lex strictly improving."""
    srt = sorted(cands, key=lambda c: (c[1]["outlay"], lex(c[1])))
    fr, bestlex = [], None
    for xs, po in srt:
        L = lex(po)
        if bestlex is None or L < bestlex:
            fr.append((xs, po)); bestlex = L
    return fr


def _ratio_key(old, new, freed):
    return ((new[0] - old[0]) / freed, (new[1] - old[1]) / freed, (new[2] - old[2]) / freed)


def _ldiff(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _ladd(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _binding(m, so):
    """Most-violated shared row (budget or a cash day): (excess, supplier set) or None."""
    best = None
    tot = sum(so.values())
    if tot > m.B:
        best = (Fraction(tot - m.B), frozenset(m.sids))
    for l in LEAD:
        for t in sorted(set(m.pay_day(s, l) for s in m.sids)):
            S = frozenset(s for s in m.sids if m.pay_day(s, l) <= t)
            e = sum(so[s] for s in S) - m.K(t)
            if e > 0 and (best is None or e > best[0]):
                best = (e, S)
    return best


def _viol(m, so):
    """Total violation over budget and every cash row (0 when all hold)."""
    v = max(Fraction(0), Fraction(sum(so.values()) - m.B))
    for l in LEAD:
        for t in sorted(set(m.pay_day(s, l) for s in m.sids)):
            e = sum(so[s] for s in m.sids if m.pay_day(s, l) <= t) - m.K(t)
            if e > 0:
                v += e
    return v


def _pout(m, pid, xs, S):
    return sum(m.price(pid, s, x) for s, x in xs.items() if s in S)


def _best_down(m, pid, cur_xs, cur_po, cands, S):
    base = _pout(m, pid, cur_xs, S)
    if base == 0:
        return None
    old = lex(cur_po)
    best = None
    for xs, p2 in cands:
        freed = base - _pout(m, pid, xs, S)
        if freed <= 0:
            continue
        key = _ratio_key(old, lex(p2), Fraction(freed))
        if best is None or key < best[0]:
            best = (key, xs, p2)
    return best


def _move(m, so, pid, old_xs, new_xs):
    so = dict(so)
    for s, x in old_xs.items():
        so[s] -= m.price(pid, s, x)
    for s, x in new_xs.items():
        so[s] += m.price(pid, s, x)
    return so


def repair_and_fill(m, cur, cands_by, fr_by=None, max_iter=50000):
    """cur: pid->xs (lex-best per product). (1) Downgrade products, one candidate at a time, by least
    lexicographic loss per piastre freed on the most-violated budget/cash row (never a whole-product
    drop unless that is the cheapest move); (2) fix supplier minimums by drop-or-top-up; (3) fill."""
    po = {pid: m.product_outcome(pid, cur[pid]) for pid in m.pids}
    so = sup_out_of(m, cur)
    b = _binding(m, so)
    S, moves, it = None, {}, 0
    while b and it < max_iter:
        it += 1
        if b[1] != S:
            S = b[1]
            moves = {pid: _best_down(m, pid, cur[pid], po[pid], cands_by[pid], S) for pid in m.pids}
        live = sorted((p for p in moves if moves[p]), key=lambda p: moves[p][0])
        v0 = _viol(m, so)
        pick = None
        for pid in live:
            so2 = _move(m, so, pid, cur[pid], moves[pid][1])
            if _viol(m, so2) < v0:
                pick = pid
                break
        if pick is None:
            break
        pid = pick
        _, xs, p2 = moves[pid]
        so = so2
        cur[pid], po[pid] = xs, p2
        moves[pid] = _best_down(m, pid, xs, p2, cands_by[pid], S)
        b = _binding(m, so)
    # (2) supplier minimums
    for _ in range(len(m.sids) * 3):
        bad = [s for s, v in so.items() if 0 < v < m.sup[s]["V"]]
        if not bad:
            break
        s = bad[0]
        base = key3(sum(po[p]["u20"] for p in m.pids), sum(po[p]["w20"] for p in m.pids),
                    sum((po[p]["cost"] for p in m.pids), Fraction(0)))
        options = []
        drop, dL = dict(cur), base
        for pid in m.pids:
            if cur[pid].get(s, 0) > 0:
                alts = [c for c in cands_by[pid] if c[0].get(s, 0) == 0] or [({}, m.product_outcome(pid, {}))]
                xs, p2 = min(alts, key=lambda c: lex(c[1]))
                dL = _ladd(dL, _ldiff(lex(p2), lex(po[pid])))
                drop[pid] = xs
        options.append((dL, drop))
        top, tL, tso = dict(cur), base, dict(so)
        for _k in range(len(m.pids)):
            if tso[s] >= m.sup[s]["V"]:
                break
            bestc = None
            for pid in m.pids:
                if s not in m.poffers[pid]:
                    continue
                oldl = lex(m.product_outcome(pid, top[pid]))
                for xs, p2 in cands_by[pid]:
                    if xs.get(s, 0) <= top[pid].get(s, 0):
                        continue
                    so2 = _move(m, tso, pid, top[pid], xs)
                    if not m.shared_ok(so2, check_V=False):
                        continue
                    L = _ladd(tL, _ldiff(lex(p2), oldl))
                    k = (not so2[s] >= m.sup[s]["V"], L)
                    if bestc is None or k < bestc[0]:
                        bestc = (k, pid, xs, so2, L)
            if bestc is None:
                break
            _, pid, xs, tso, tL = bestc
            top[pid] = xs
        if tso[s] >= m.sup[s]["V"]:
            options.append((tL, top))
        feas = [o for o in options if m.shared_ok(sup_out_of(m, o[1]), check_V=False)]
        pick = min(feas or options, key=lambda o: o[0])[1]
        cur = dict(pick)
        so = sup_out_of(m, cur)
        po = {pid: m.product_outcome(pid, cur[pid]) for pid in m.pids}
    cur, so, po = improve(m, cur, cands_by)
    return cur


def improve(m, cur, cands_by, rounds=50):
    po = {pid: m.product_outcome(pid, cur[pid]) for pid in m.pids}
    so = sup_out_of(m, cur)
    for _ in range(rounds):
        best = None
        for pid in m.pids:
            old = lex(po[pid])
            for xs, p2 in cands_by[pid]:
                L = lex(p2)
                if not L < old:
                    continue
                so2 = dict(so)
                for s, x in cur[pid].items():
                    so2[s] -= m.price(pid, s, x)
                for s, x in xs.items():
                    so2[s] += m.price(pid, s, x)
                if not m.shared_ok(so2):
                    continue
                extra = sum(so2.values()) - sum(so.values())
                gain = (old[0] - L[0], old[1] - L[1], old[2] - L[2])
                if extra <= 0:
                    key = (0, tuple(-g for g in gain))
                else:
                    key = (1, tuple(-Fraction(g) / extra for g in gain))
                if best is None or key < best[0]:
                    best = (key, pid, xs, p2, so2)
        if best is None:
            break
        _, pid, xs, p2, so2 = best
        cur[pid], po[pid], so = xs, p2, so2
    return cur, so, po


def b2p(m, return_cands=False):
    cands_by, fr_by, info = {}, {}, {"reduced": []}
    cur = {}
    for pid in m.pids:
        cands, full = candidates(m, pid)
        if not full:
            info["reduced"].append(pid)
        cands = prune(cands)
        cands_by[pid] = cands
        fr_by[pid] = frontier(cands)  # ascending outlay
        cur[pid] = min(cands, key=lambda c: lex(c[1]))[0]
    unconstrained_ok = m.shared_ok(sup_out_of(m, cur))
    info["unconstrained_feasible"] = unconstrained_ok
    info["exact_claim"] = bool(unconstrained_ok and not info["reduced"])
    if not unconstrained_ok:
        cur = repair_and_fill(m, cur, cands_by, fr_by)
        while not m.shared_ok(sup_out_of(m, cur)):  # safety net, never expected to bind
            pid = max(m.pids, key=lambda p: m.product_outcome(p, cur[p])["outlay"])
            cur[pid] = {}
            info["safety_net"] = info.get("safety_net", 0) + 1
    if return_cands:
        return flatten(cur), info, cands_by
    return flatten(cur), info


# ---------------------------------------------------------------- B3 (v2 value-density greedy)
def _steps(m, pid, sid, x, jumps):
    o = m.offers[(pid, sid)]
    n, M, xb = o["mult"], o["moq"], m.xbar[(pid, sid)]
    lo = n * (-(-max(M, n) // n))
    out = set()
    nx = lo if x == 0 else x + n
    if nx <= xb:
        out.add(nx)
    th = [t["b"] for t in o["tiers"][1:]]
    if o["bonus"] and o["bonus"].get("beta"):
        b = o["bonus"]["beta"]
        th += [b * j for j in range(1, min(xb // b, 60) + 1)]
    th += jumps.get((pid, sid), [])
    for t in th:
        t = n * (-(-max(t, lo) // n))
        if x < t <= xb:
            out.add(t)
    return sorted(out)


def greedy(m, start=None, jumps=None):
    jumps = jumps or {}
    cur = {pid: dict(start.get(pid, {})) if start else {} for pid in m.pids}
    po = {pid: m.product_outcome(pid, cur[pid]) for pid in m.pids}
    so = sup_out_of(m, cur)
    cache = {}

    def steps_for(pid):
        res = []
        base = po[pid]
        for sid in m.poffers[pid]:
            x = cur[pid].get(sid, 0)
            for nx in _steps(m, pid, sid, x, jumps):
                xs = dict(cur[pid]); xs[sid] = nx
                p2 = m.product_outcome(pid, xs)
                du = p2["u20"] - base["u20"]; dw = p2["w20"] - base["w20"]; dc = p2["cost"] - base["cost"]
                dout = p2["outlay"] - base["outlay"]
                if OBJECTIVE == "loss":
                    dT = du + dw + 20 * dc  # change in 20 x total economic loss
                    if dT < 0:
                        dens = Fraction(-dT) / dout if dout > 0 else Fraction(10 ** 18)
                        res.append(((0, -dens, du), pid, sid, nx, xs, p2))
                    continue
                if du < 0:
                    dens = Fraction(-du, dout) if dout > 0 else Fraction(10 ** 18)
                    key = (0, -dens, dw)
                elif du == 0 and dw <= 0 and dc < 0:
                    key = (1, dc, dw)
                else:
                    continue
                res.append((key, pid, sid, nx, xs, p2))
        return res

    # Heap with lazy invalidation. Equivalent to "sort all steps, take the first feasible one":
    # ties are broken by (product order, step order) exactly as the stable sort did; a step that is
    # infeasible stays infeasible while no supplier outlay decreases (H5/H6 are monotone), so it is
    # parked and re-queued only after a move that lowers some supplier's outlay.
    import heapq
    pidx = {pid: k for k, pid in enumerate(m.pids)}
    version = {pid: 0 for pid in m.pids}
    heap, parked = [], []

    def push(pid):
        for j, st in enumerate(steps_for(pid)):
            heapq.heappush(heap, (st[0], pidx[pid], j, version[pid], st))

    for pid in m.pids:
        push(pid)
    while heap:
        ent = heapq.heappop(heap)
        key, _, _, ver, (k_, pid, sid, nx, xs, p2) = ent
        if ver != version[pid]:
            continue
        delta = m.price(pid, sid, nx) - m.price(pid, sid, cur[pid].get(sid, 0))
        so2 = dict(so)
        so2[sid] += delta
        if not m.shared_ok(so2, check_V=False):
            parked.append(ent)
            continue
        cur[pid], po[pid], so = xs, p2, so2
        version[pid] += 1
        push(pid)
        if delta < 0 and parked:
            for e in parked:
                if e[3] == version[e[4][1]]:
                    heapq.heappush(heap, e)
            parked = []
    return cur


def _greedy_v(m, jumps=None):
    """Greedy, then drop suppliers left below their minimum value V and re-run once on the rest."""
    cur = greedy(m, jumps=jumps)
    so = sup_out_of(m, cur)
    bad = {s for s, v in so.items() if 0 < v < m.sup[s]["V"]}
    if bad:
        m2 = _restrict(m, bad)
        cur = greedy(m2, jumps=jumps)
        so = sup_out_of(m, cur)
        bad2 = {s for s, v in so.items() if 0 < v < m.sup[s]["V"]}
        for pid in cur:
            cur[pid] = {s: x for s, x in cur[pid].items() if s not in bad2}
    return cur


def b3(m):
    return flatten(_greedy_v(m)), {}


class _restrict:
    """View of a Model with some suppliers removed from every product's offers."""

    def __init__(self, m, drop):
        self.__dict__["_m"] = m
        self.__dict__["poffers"] = {pid: [s for s in v if s not in drop] for pid, v in m.poffers.items()}

    def __getattr__(self, k):
        return getattr(self._m, k)


# ---------------------------------------------------------------- H-1 manager coverage rule
def h1(m):
    plan = {}
    T = m.T
    for pid in m.pids:
        if not m.poffers[pid]:
            continue
        p = m.prod[pid]
        pre = m.prefix[(pid, "base")]
        best = None
        for sid in m.poffers[pid]:
            o = m.offers[(pid, sid)]
            a = m.arrival(sid, "nominal")
            if a >= T:
                continue
            end = min(a + o["life"], T)
            # on-hand usable: units that base demand can absorb before each lot expires
            oh = 0
            for l in sorted(p["lots"], key=lambda l: l["exp"]):
                if l["exp"] < 0:  # already expired: covers nothing
                    continue
                cap = pre[min(l["exp"] + 1, T)] - oh
                oh += max(0, min(l["qty"], cap))
            target = max(0, pre[end] - oh)
            if target == 0:
                continue
            n, M, xb = o["mult"], o["moq"], m.xbar[(pid, sid)]
            lo = n * (-(-max(M, n) // n))
            q = max(lo, n * (-(-target // n)))
            opts = {q}
            for t in o["tiers"][1:]:
                if q < t["b"] <= q * 5 // 4:
                    opts.add(n * (-(-t["b"] // n)))
            bo = o["bonus"]
            if bo and bo.get("beta") and q < bo["beta"] <= q * 5 // 4:
                opts.add(n * (-(-bo["beta"] // n)))
            for qq in opts:
                if qq > xb:
                    continue
                g = m.free(pid, sid, qq)
                if g == 0:
                    gl = 0
                elif bo["life_free"] >= end - a:
                    gl = g
                else:
                    gl = min(g, max(0, pre[min(a + bo["life_free"], T)] - pre[a]))
                sell = min(qq + gl, max(1, pre[T] - pre[a]))
                eff = Fraction(m.price(pid, sid, qq), max(1, sell))
                if best is None or (eff, qq) < (best[0], best[2]):
                    best = (eff, sid, qq)
        if best:
            plan[(pid, best[1])] = best[2]
    # repair H5/H6: reduce lines with the lowest value density one grid step at a time
    def density(k):
        pid, sid = k
        return Fraction(m.prod[pid]["retail"] * plan[k], m.price(pid, sid, plan[k]))
    for _ in range(100000):
        so = m.plan_outlays(plan)
        if m.shared_ok(so, check_V=False):
            break
        k = min(plan, key=density)
        o = m.offers[k]
        lo = o["mult"] * (-(-max(o["moq"], o["mult"]) // o["mult"]))
        nx = plan[k] - o["mult"]
        if nx < lo:
            del plan[k]
        else:
            plan[k] = nx
    so = m.plan_outlays(plan)
    bad = {s for s, v in so.items() if 0 < v < m.sup[s]["V"]}
    plan = {k: v for k, v in plan.items() if k[1] not in bad}
    return plan, {}


# ---------------------------------------------------------------- HS: portfolio + local search
def by_prod(m, plan):
    out = {pid: {} for pid in m.pids}
    for (pid, sid), x in plan.items():
        if x:
            out[pid][sid] = x
    return out


def hs(m):
    """Best of B2' and B3 (+ coverage jumps), then single-product and pair-swap local search."""
    p2, info, cands_by = b2p(m, return_cands=True)
    jumps = {}
    for pid in m.pids:
        for sid in m.poffers[pid]:
            jumps[(pid, sid)] = reduced_domain(m, pid, sid)
    # every start must be a complete feasible plan: the V-repaired jump greedy and plain B3 are
    # both included so HS is never lexicographically worse than its own B3 component (C2006)
    starts = [by_prod(m, p2), _greedy_v(m, jumps), _greedy_v(m)]
    starts = [s for s in starts if m.shared_ok(sup_out_of(m, s))]
    if not starts:
        starts = [by_prod(m, p2)]
    cur = min(starts, key=lambda s: tot_lex(m, s))
    cur, so, po = improve(m, dict(cur), cands_by, rounds=200)
    # pair swaps: downgrade j to fund an upgrade of i (delta-evaluated)
    fr_by = {pid: frontier(cands_by[pid]) for pid in m.pids}
    so = sup_out_of(m, cur)
    for _ in range(20):
        po = {pid: m.product_outcome(pid, cur[pid]) for pid in m.pids}
        ups = []
        for pid in m.pids:
            oldL = lex(po[pid])
            for xs, p2c in cands_by[pid]:
                d = _ldiff(lex(p2c), oldL)
                if d < (0, 0, 0):
                    ups.append((d, pid, xs))
        ups.sort(key=lambda u: u[0])
        best = None
        for d_i, pid, xs in ups[:150]:
            so_i = _move(m, so, pid, cur[pid], xs)
            for pj in m.pids:
                if pj == pid:
                    continue
                oj = lex(po[pj])
                for xj, pjc in fr_by[pj]:
                    if pjc["outlay"] >= po[pj]["outlay"]:
                        break
                    tot = _ladd(d_i, _ldiff(lex(pjc), oj))
                    if not tot < (0, 0, 0) or (best is not None and not tot < best[0]):
                        continue
                    so2 = _move(m, so_i, pj, cur[pj], xj)
                    if m.shared_ok(so2):
                        best = (tot, pid, xs, pj, xj)
        if best is None:
            break
        _, pid, xs, pj, xj = best
        cur[pid], cur[pj] = xs, xj
        cur, so, po = improve(m, cur, cands_by, rounds=200)
    info = dict(info)
    return flatten(cur), info


METHODS = {"B0": b0, "B1": b1, "B2": b2, "B2p": b2p, "B3": b3, "H1": h1, "HS": hs}
