"""RT-1605 shared core: input refusal, pricing, FEFO evaluator (exact integers/Fractions).

Expectations are held as integers scaled by 20 (every scenario weight is a multiple of 1/20),
except the carryover credit, which is a Fraction.
"""
from fractions import Fraction
from functools import lru_cache

DEM = ("low", "base", "high")
LEAD = ("nominal", "late")


CACHE_MAX = 250_000


class Refused(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _is_int(v):
    return type(v) is int  # bool and float are refused


def _frac(v):
    if type(v) is bool or isinstance(v, float):
        raise Refused("BAD_NUMBER")
    try:
        f = Fraction(v)
    except Exception:
        raise Refused("BAD_NUMBER")
    return f


def check_instance(inst):
    """Raise Refused(code) on any v2 §3 refusal condition or malformed input. Never raises anything else."""
    try:
        _check(inst)
    except Refused:
        raise
    except Exception as e:  # malformed structure: refuse, never crash
        raise Refused("MALFORMED")


def _check(inst):
    def need(d, k, code):
        if not isinstance(d, dict) or k not in d or d[k] is None:
            raise Refused(code)
        return d[k]

    def need_int(d, k, code, lo=None):
        v = need(d, k, code)
        if not _is_int(v):
            raise Refused("BAD_TYPE_" + k.upper())
        if lo is not None and v < lo:
            raise Refused(code.replace("MISSING", "BAD"))
        return v
    T = need(inst, "T", "MISSING_HORIZON")
    if not _is_int(T) or T <= 0:
        raise Refused("BAD_HORIZON")
    if inst.get("currency") != "EGP":
        raise Refused("CURRENCY")
    for k, code in (("budget", "MISSING_BUDGET"), ("K0", "MISSING_K0")):
        need_int(inst, k, code)
        if inst[k] < 0:
            raise Refused("NEGATIVE_" + k.upper())
    if _frac(need(inst, "r", "MISSING_R")) < 0:
        raise Refused("NEGATIVE_R")
    w = need(inst, "weights", "MISSING_WEIGHTS")
    try:
        wd = [_frac(w["demand"][k]) for k in DEM]
        wl = [_frac(w["lead"][k]) for k in LEAD]
    except Exception:
        raise Refused("MISSING_WEIGHTS")
    if sum(wd) != 1 or sum(wl) != 1 or min(wd + wl) < 0:
        raise Refused("WEIGHTS")
    for a in wd:
        for b in wl:
            if (a * b * 20).denominator != 1:
                raise Refused("WEIGHTS_GRID")
    products = need(inst, "products", "MISSING_PRODUCTS")
    suppliers = need(inst, "suppliers", "MISSING_SUPPLIERS")
    offers = need(inst, "offers", "MISSING_OFFERS")
    if not (isinstance(products, list) and isinstance(suppliers, list) and isinstance(offers, list)):
        raise Refused("MALFORMED")
    if not products or not suppliers or not offers:
        raise Refused("EMPTY_ENTITIES")
    pids, sids = set(), set()
    for p in products:
        if not isinstance(p.get("id"), str) or not p["id"]:
            raise Refused("BAD_ID")
        if p.get("id") in pids:
            raise Refused("DUP_PRODUCT")
        pids.add(p.get("id"))
        rp = p.get("retail")
        if rp is None:
            raise Refused("MISSING_RETAIL")
        if not _is_int(rp) or rp <= 0:
            raise Refused("BAD_RETAIL")
        for k in ("R", "S"):
            if p.get(k) is None:
                raise Refused("MISSING_RS")
            if not _is_int(p[k]) or p[k] < 0:
                raise Refused("NEGATIVE_RS")
        dem = p.get("demand")
        if not dem or any(k not in dem or dem[k] is None for k in DEM):
            raise Refused("MISSING_DEMAND")
        for k in DEM:
            if len(dem[k]) != T:
                raise Refused("DEMAND_LENGTH")
            if any((not _is_int(v)) or v < 0 for v in dem[k]):
                raise Refused("NEGATIVE_DEMAND")
        for l in p.get("lots") or []:
            if l.get("qty") is None or l.get("exp") is None:
                raise Refused("BAD_LOT")
            if not _is_int(l["qty"]) or not _is_int(l["exp"]):
                raise Refused("BAD_LOT")
            if l["qty"] < 0:
                raise Refused("NEGATIVE_STOCK")
    for s in suppliers:
        if not isinstance(s.get("id"), str) or not s["id"]:
            raise Refused("BAD_ID")
        if s.get("id") in sids:
            raise Refused("DUP_SUPPLIER")
        sids.add(s.get("id"))
        for k in ("V", "term", "lead", "delay"):
            if s.get(k) is None:
                raise Refused("MISSING_TERMS")
            if not _is_int(s[k]):
                raise Refused("MISSING_TERMS")
        if s["V"] < 0:
            raise Refused("NEGATIVE_V")
        if s["lead"] < 0 or s["delay"] < 0:
            raise Refused("NEGATIVE_LEAD")
    seen = set()
    for o in offers:
        if o.get("product") not in pids or o.get("supplier") not in sids:
            raise Refused("UNKNOWN_REF")
        key = (o["product"], o["supplier"])
        if key in seen:
            raise Refused("DUP_OFFER")
        seen.add(key)
        if o.get("currency") != "EGP":
            raise Refused("CURRENCY")
        tiers = o.get("tiers")
        if not tiers:
            raise Refused("MISSING_PRICE")
        if tiers[0].get("b") != 0:
            raise Refused("TIER_B0")
        for t in tiers:
            if t.get("price") is None:
                raise Refused("MISSING_PRICE")
            if not _is_int(t["price"]) or not _is_int(t.get("b")):
                raise Refused("BAD_PRICE")
            if t["price"] <= 0:
                raise Refused("NONPOSITIVE_PRICE")
        for a, b in zip(tiers, tiers[1:]):
            if not (b["b"] > a["b"] and b["price"] < a["price"]):
                raise Refused("TIER_MONOTONE")
        for k in ("moq", "mult", "life"):
            if o.get(k) is None:
                raise Refused("MISSING_" + k.upper())
            if not _is_int(o[k]):
                raise Refused("BAD_TYPE_" + k.upper())
        if o["mult"] <= 0:
            raise Refused("BAD_MULT")
        if o["moq"] < 0:
            raise Refused("NEGATIVE_MOQ")
        if o["life"] <= 0:
            raise Refused("BAD_LIFE")
        bo = o.get("bonus")
        if bo is not None:
            be, ph = bo.get("beta"), bo.get("phi")
            if be is None or ph is None or not _is_int(be) or not _is_int(ph) or be < 0 or ph < 0 \
                    or (be > 0) != (ph > 0):
                raise Refused("BAD_BONUS")
            if be > 0:
                lf = bo.get("life_free")
                if lf is None or not _is_int(lf) or lf <= 0:
                    raise Refused("BAD_BONUS")
                if lf > o["life"]:
                    raise Refused("FREE_LIFE")


class Model:
    """Pre-processed instance."""

    def __init__(self, inst):
        check_instance(inst)
        import copy as _copy
        inst = _copy.deepcopy(inst)
        for p in inst["products"]:
            p["lots"] = p.get("lots") or []
        for o in inst["offers"]:
            o["bonus"] = o.get("bonus") or None
        self.inst = inst
        self.T = inst["T"]
        self.B = int(inst["budget"])
        self.K0 = Fraction(inst["K0"])
        self.r = Fraction(inst["r"])
        w = inst["weights"]
        self.scen = []  # (dem_level, lead_level, w20)
        for d in DEM:
            for l in LEAD:
                self.scen.append((d, l, int(Fraction(w["demand"][d]) * Fraction(w["lead"][l]) * 20)))
        self.sup = {s["id"]: s for s in inst["suppliers"]}
        self.sids = [s["id"] for s in inst["suppliers"]]
        self.prod = {p["id"]: p for p in inst["products"]}
        self.pids = [p["id"] for p in inst["products"]]
        self.offers = {}
        self.poffers = {pid: [] for pid in self.pids}
        for o in inst["offers"]:
            self.offers[(o["product"], o["supplier"])] = o
            self.poffers[o["product"]].append(o["supplier"])
        for pid in self.pids:
            self.poffers[pid].sort(key=lambda s: self.sids.index(s))
        T = self.T
        self.kappa = {}
        self.dbar30 = {}
        self.prefix = {}
        for pid in self.pids:
            p = self.prod[pid]
            u = self.poffers[pid][0] if self.poffers[pid] else None
            self.kappa[pid] = self.offers[(pid, u)]["tiers"][0]["price"] if u is not None else 0
            self.dbar30[pid] = Fraction(30 * sum(p["demand"]["base"]), T)
            for d in DEM:
                pre = [0]
                for v in p["demand"][d]:
                    pre.append(pre[-1] + v)
                self.prefix[(pid, d)] = pre
        self.xbar = {}
        for (pid, sid), o in self.offers.items():
            p = self.prod[pid]
            dh = sum(p["demand"]["high"])
            oh = sum(l["qty"] for l in p["lots"] if l["exp"] >= 0)
            beta = (o["bonus"] or {}).get("beta", 0) or 0
            bK = o["tiers"][-1]["b"]
            n = o["mult"]
            m = max(dh - oh, o["moq"], bK, beta, 0)
            self.xbar[(pid, sid)] = n * (-(-m // n))

    # ---- offer helpers
    def price(self, pid, sid, x):
        if x == 0:
            return 0
        o = self.offers[(pid, sid)]
        c = o["tiers"][0]["price"]
        for t in o["tiers"]:
            if x >= t["b"]:
                c = t["price"]
        return c * x

    def free(self, pid, sid, x):
        bo = self.offers[(pid, sid)]["bonus"]
        if not bo or not bo.get("beta"):
            return 0
        return bo["phi"] * (x // bo["beta"])

    def arrival(self, sid, lead_level):
        s = self.sup[sid]
        return s["lead"] + (s["delay"] if lead_level == "late" else 0)

    def pay_day(self, sid, lead_level):
        s = self.sup[sid]
        if s["term"] >= 0:
            d = max(0, self.arrival(sid, lead_level) + s["term"])
        else:
            d = max(0, s["lead"] + s["term"])
        return min(d, self.T - 1)

    def K(self, t):
        return self.K0 + self.r * t

    def domain_size(self, pid, sid):
        o = self.offers[(pid, sid)]
        n, xb = o["mult"], self.xbar[(pid, sid)]
        start = n * (-(-max(o["moq"], n) // n))
        return 1 + (0 if start > xb else (xb - start) // n + 1)

    def domain(self, pid, sid):
        o = self.offers[(pid, sid)]
        n, M, xb = o["mult"], o["moq"], self.xbar[(pid, sid)]
        start = max(M, n)
        start = n * (-(-start // n))
        return [0] + list(range(start, xb + 1, n))

    # ---- per product outcome, interval FEFO (exact; used by methods for speed)
    def lots_for(self, pid, xs, lead_level):
        """xs: dict sid->x. Returns list of (arrival, exp, qty, is_new, key)."""
        p = self.prod[pid]
        lots = []
        for j, l in enumerate(p["lots"]):
            if l["qty"] > 0:
                lots.append((0, l["exp"], l["qty"], False, (0, j, 0)))
        for sid, x in xs.items():
            if x <= 0:
                continue
            o = self.offers[(pid, sid)]
            a = self.arrival(sid, lead_level)
            si = self.sids.index(sid)
            lots.append((a, a + o["life"] - 1, x, True, (1, si, 0)))
            g = self.free(pid, sid, x)
            if g > 0:
                lots.append((a, a + o["bonus"]["life_free"] - 1, g, True, (1, si, 1)))
        return lots

    def product_outcome(self, pid, xs):
        """Returns dict with u20 (20E[U^v]), w20, credit (E, Fraction), plus per-scenario lists."""
        key = (pid, tuple(sorted((s, x) for s, x in xs.items() if x > 0)))
        return _po_cached(self, key)

    def _product_outcome(self, pid, xs):
        T = self.T
        rho, kap = self.prod[pid]["retail"], self.kappa[pid]
        cap_T = 30 * self.prefix[(pid, "base")][T]  # 30*dbar*T, integer
        u20 = w20 = 0
        crT = 0  # credit * 40T, integer
        qnew20 = 0
        per = []
        lots_by_lead = {l: self.lots_for(pid, xs, l) for l in LEAD}
        for d, l, w in self.scen:
            U, W, SC, Qn = fefo_interval(lots_by_lead[l], self.prefix[(pid, d)], T)
            u20 += w * rho * U
            w20 += w * kap * W
            qnew20 += w * Qn
            crT += w * kap * min(SC * T, cap_T)
            per.append((U, W, SC, Qn))
        cr = Fraction(crT, 40 * T)
        outlay = sum(self.price(pid, s, x) for s, x in xs.items())
        return {"u20": u20, "w20": w20, "credit": cr, "outlay": outlay,
                "cost": outlay - cr, "qnew20": qnew20}

    def plan_outlays(self, plan):
        """plan: dict (pid,sid)->x. Per-supplier outlay."""
        out = {s: 0 for s in self.sids}
        for (pid, sid), x in plan.items():
            if x:
                out[sid] += self.price(pid, sid, x)
        return out

    def shared_ok(self, sup_out, check_V=True):
        """H4 (optional), H5, H6 given per-supplier outlays."""
        tot = sum(sup_out.values())
        if tot > self.B:
            return False
        if check_V:
            for s, v in sup_out.items():
                if v > 0 and v < self.sup[s]["V"]:
                    return False
        return self.cash_ok(sup_out)

    def cash_excess(self, sup_out):
        """Max over (t, scenario) of cumulative payments - K_t (<=0 means ok)."""
        worst = None
        for l in LEAD:
            days = sorted(set(self.pay_day(s, l) for s in self.sids if sup_out.get(s, 0) > 0))
            for t in days:
                cum = sum(v for s, v in sup_out.items() if v > 0 and self.pay_day(s, l) <= t)
                e = cum - self.K(t)
                if worst is None or e > worst:
                    worst = e
        return worst if worst is not None else Fraction(-1)

    def cash_ok(self, sup_out):
        return self.cash_excess(sup_out) <= 0


def _po_cached(m, key):
    c = m.__dict__.setdefault("_cache", {})
    v = c.get(key)
    if v is None:
        if len(c) >= CACHE_MAX:  # bounded memory: drop the memo, results are recomputed exactly
            c.clear()
        v = m._product_outcome(key[0], dict(key[1]))
        c[key] = v
    return v


def fefo_interval(lots, prefix, T):
    """Exact FEFO outcome using event intervals (lot set constant inside an interval).
    lots: (arrival, exp, qty, is_new, key). Returns (U, W, SC, Qnew)."""
    if not lots:
        return prefix[T], 0, 0, 0
    ev = {0, T}
    for a, e, q, n, k in lots:
        if 0 < a < T:
            ev.add(a)
        if 0 < e + 1 < T:
            ev.add(e + 1)
    ev = sorted(ev)
    order = sorted(range(len(lots)), key=lambda j: (lots[j][1], lots[j][4]))
    rem = [l[2] for l in lots]
    sold_total = 0
    qnew = 0
    W = 0
    for t0, t1 in zip(ev, ev[1:]):
        D = prefix[t1] - prefix[t0]
        for j in order:
            if D == 0:
                break
            a, e = lots[j][0], lots[j][1]
            if a <= t0 and e >= t1 - 1 and rem[j] > 0:
                s = rem[j] if rem[j] < D else D
                rem[j] -= s
                D -= s
                sold_total += s
                if lots[j][3]:
                    qnew += s
    SC = 0
    for j, (a, e, q, n, k) in enumerate(lots):
        if e <= T - 1:
            W += rem[j]
        else:
            r = e + 1 - T
            if r <= 13:
                W += rem[j]
            else:
                SC += rem[j]
    return prefix[T] - sold_total, W, SC, qnew


def fefo_daily(lots, demand, T):
    """Daily FEFO (used by the full evaluator for stockout days). Same outputs + stockout days."""
    order = sorted(range(len(lots)), key=lambda j: (lots[j][1], lots[j][4]))
    rem = [l[2] for l in lots]
    U = Qn = sod = 0
    for t in range(T):
        D = demand[t]
        for j in order:
            if D == 0:
                break
            a, e = lots[j][0], lots[j][1]
            if a <= t <= e and rem[j] > 0:
                s = min(rem[j], D)
                rem[j] -= s
                D -= s
                if lots[j][3]:
                    Qn += s
        if D > 0:
            U += D
            sod += 1
    W = SC = 0
    for j, (a, e, q, n, k) in enumerate(lots):
        if e <= T - 1:
            W += rem[j]
        elif e + 1 - T <= 13:
            W += rem[j]
        else:
            SC += rem[j]
    return U, W, SC, Qn, sod


def evaluate(m, plan):
    """Full evaluation of a plan (dict (pid,sid)->x). Returns claims + hard-violation list."""
    viol = []
    for (pid, sid), x in plan.items():
        if (pid, sid) not in m.offers:
            viol.append(("H7", pid, sid))
            continue
        o = m.offers[(pid, sid)]
        if not _is_int(x):
            viol.append(("H1", pid, sid))
            continue
        if x < 0 or x > m.xbar[(pid, sid)]:
            viol.append(("H1", pid, sid))
        if x % o["mult"]:
            viol.append(("H2", pid, sid))
        if 0 < x < o["moq"]:
            viol.append(("H3", pid, sid))
    plan = {k: v for k, v in plan.items() if k in m.offers and _is_int(v) and v > 0}
    sup_out = m.plan_outlays(plan)
    for s, v in sup_out.items():
        if 0 < v < m.sup[s]["V"]:
            viol.append(("H4", s))
    total = sum(sup_out.values())
    if total > m.B:
        viol.append(("H5",))
    peak = Fraction(0)
    pays = []
    for l in LEAD:
        for t in range(m.T):
            cum = sum(v for s, v in sup_out.items() if v > 0 and m.pay_day(s, l) <= t)
            if cum > m.K(t):
                viol.append(("H6", l, t))
                break
            if m.K(t) > 0:
                peak = max(peak, Fraction(cum) / m.K(t))
            elif cum > 0:
                peak = max(peak, Fraction(10 ** 9))
        for s, v in sup_out.items():
            if v > 0:
                pays.append({"supplier": s, "lead": l, "day": m.pay_day(s, l), "amount": v})
    per_prod = []
    u20 = w20 = qn20 = 0
    U20 = W20 = 0
    credit = Fraction(0)
    sod20 = 0
    for pid in m.pids:
        xs = {sid: plan.get((pid, sid), 0) for sid in m.poffers[pid]}
        rho, kap = m.prod[pid]["retail"], m.kappa[pid]
        for d, l, w in m.scen:
            lots = m.lots_for(pid, xs, l)
            U, W, SC, Qn, sod = fefo_daily(lots, m.prod[pid]["demand"][d], m.T)
            per_prod.append({"product": pid, "demand": d, "lead": l, "U": U, "W": W, "SC": SC,
                             "Qnew": Qn, "stockout_days": sod})
            u20 += w * rho * U
            w20 += w * kap * W
            U20 += w * U
            W20 += w * W
            qn20 += w * Qn
            sod20 += w * sod
            credit += Fraction(w, 20) * Fraction(kap, 2) * min(Fraction(SC), m.dbar30[pid])
    cost = total - credit
    eq = Fraction(qn20, 20)
    cpsu = (cost / eq) if eq > 0 else None
    price_claims = [{"product": p, "supplier": s_, "x": x, "outlay": m.price(p, s_, x)} for (p, s_), x in plan.items()]
    free_claims = [{"product": p, "supplier": s_, "x": x, "free": m.free(p, s_, x),
                    "life_free": (m.offers[(p, s_)]["bonus"] or {}).get("life_free")}
                   for (p, s_), x in plan.items() if (m.offers[(p, s_)]["bonus"] or {}).get("beta")]
    return {"violations": viol, "outlay": total, "price_claims": price_claims, "free_claims": free_claims, "supplier_outlay": sup_out, "payments": pays,
            "u20": u20, "w20": w20, "EUv": str(Fraction(u20, 20)), "EWv": str(Fraction(w20, 20)),
            "EU": str(Fraction(U20, 20)), "EW": str(Fraction(W20, 20)),
            "credit": str(credit), "cost": str(cost), "EQnew": str(eq),
            "cpsu": (str(cpsu) if cpsu is not None else None),
            "stockout_days": str(Fraction(sod20, 20 * len(m.pids))),
            "peak_cash": str(peak), "per_product": per_prod}


def lexkey(ev):
    return (ev["u20"], ev["w20"], Fraction(ev["cost"]))


def plan_to_json(plan):
    return [{"product": p, "supplier": s, "x": x} for (p, s), x in sorted(plan.items()) if x]


def plan_from_json(lines):
    return {(l["product"], l["supplier"]): l["x"] for l in lines}
