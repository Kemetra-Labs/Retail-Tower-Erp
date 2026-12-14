"""RT-1605 independent validator. Written from the protocol text (v2 §3-§7, §12).
Imports nothing from gen/core/methods/milp. Exact arithmetic (int + Fraction).

validate(instance, plan_lines, claims) -> {"status": "REFUSED"|"PASS"|"FAIL", "reason", "checks", "findings"}
claims: the evaluator's claimed outcomes (or None to only re-derive).
"""
from fractions import Fraction as Q

DL = ["low", "base", "high"]
LL = ["nominal", "late"]


def _int(v):
    return type(v) is int


def refusal(I):
    try:
        return _refusal(I)
    except Exception:
        return "malformed"


def _refusal(I):
    T = I.get("T")
    if not _int(T) or T < 1:
        return "horizon"
    if I.get("currency") != "EGP":
        return "currency"
    for k in ("budget", "K0", "r"):
        if I.get(k) is None:
            return "shared_missing"
        if k != "r" and not _int(I[k]):
            return "shared_bad"
        if isinstance(I[k], (float, bool)):
            return "shared_bad"
        try:
            if Q(I[k]) < 0:
                return "shared_negative"
        except Exception:
            return "shared_bad"
    try:
        if any(isinstance(I["weights"][g][k], (float, bool)) for g, ks in (("demand", DL), ("lead", LL)) for k in ks):
            return "weights"
        wd = {k: Q(I["weights"]["demand"][k]) for k in DL}
        wl = {k: Q(I["weights"]["lead"][k]) for k in LL}
    except Exception:
        return "weights"
    if any((a * b * 20).denominator != 1 for a in wd.values() for b in wl.values()):
        return "weights_grid"
    if sum(wd.values()) != 1 or sum(wl.values()) != 1 or any(v < 0 for v in list(wd.values()) + list(wl.values())):
        return "weights"
    P = I.get("products") or []
    S = I.get("suppliers") or []
    if not P or not S or not I.get("offers"):
        return "missing_entities"
    pid = [p.get("id") for p in P]
    sid = [s.get("id") for s in S]
    if any(not isinstance(x, str) or not x for x in pid + sid):
        return "bad_id"
    if len(set(pid)) != len(pid) or len(set(sid)) != len(sid):
        return "duplicate_entity"
    for p in P:
        if not _int(p.get("retail")) or p["retail"] <= 0:
            return "retail"
        if not _int(p.get("R")) or not _int(p.get("S")) or p["R"] < 0 or p["S"] < 0:
            return "reorder_levels"
        dm = p.get("demand") or {}
        for k in DL:
            ser = dm.get(k)
            if ser is None or len(ser) != T or any(type(v) is not int or v < 0 for v in ser):
                return "demand"
        for lot in p.get("lots") or []:
            if not _int(lot.get("qty")) or not _int(lot.get("exp")) or lot["qty"] < 0:
                return "stock"
    for s in S:
        if any(not _int(s.get(k)) for k in ("V", "term", "lead", "delay")):
            return "supplier_terms"
        if s["V"] < 0 or s["lead"] < 0 or s["delay"] < 0:
            return "supplier_terms"
    pairs = set()
    for o in I["offers"]:
        pr = (o.get("product"), o.get("supplier"))
        if pr[0] not in pid or pr[1] not in sid:
            return "unknown_reference"
        if pr in pairs:
            return "duplicate_offer"
        pairs.add(pr)
        if o.get("currency") != "EGP":
            return "currency"
        tl = o.get("tiers") or []
        if not tl or tl[0].get("b") != 0:
            return "tiers"
        for t in tl:
            if not _int(t.get("price")) or not _int(t.get("b")) or t["price"] <= 0:
                return "price"
        for i in range(1, len(tl)):
            if tl[i]["b"] <= tl[i - 1]["b"] or tl[i]["price"] >= tl[i - 1]["price"]:
                return "tiers"
        if not _int(o.get("moq")) or not _int(o.get("mult")) or not _int(o.get("life")):
            return "offer_terms"
        if o["mult"] < 1 or o["moq"] < 0 or o["life"] < 1:
            return "offer_terms"
        bn = o.get("bonus")
        if bn is not None:
            if not isinstance(bn, dict) or "beta" not in bn or "phi" not in bn:
                return "bonus"
            be, ph = bn.get("beta", 0), bn.get("phi", 0)
            if not _int(be) or not _int(ph) or be < 0 or ph < 0 or ((be > 0) ^ (ph > 0)):
                return "bonus"
            if be > 0 and (not _int(bn.get("life_free")) or bn["life_free"] < 1 or bn["life_free"] > o["life"]):
                return "bonus"
    return None


def validate(I, plan_lines, claims=None):
    why = refusal(I)
    if why:
        return {"status": "REFUSED", "reason": why, "checks": {}, "findings": []}
    T = I["T"]
    findings = []
    checks = {k: True for k in ("V2_integral_bound_offered", "V3_multiple", "V4_moq", "V7_min_value",
                                "V8_budget", "V9_cash", "V5_price", "V6_bonus", "V11_replay",
                                "V12_outcomes")}

    def fail(c, msg):
        checks[c] = False
        findings.append(f"{c}: {msg}")

    prod = {p["id"]: p for p in I["products"]}
    sup = {s["id"]: s for s in I["suppliers"]}
    sorder = [s["id"] for s in I["suppliers"]]
    off = {(o["product"], o["supplier"]): o for o in I["offers"]}
    first_sup = {}
    for o in I["offers"]:
        cur = first_sup.get(o["product"])
        if cur is None or sorder.index(o["supplier"]) < sorder.index(cur):
            first_sup[o["product"]] = o["supplier"]
    qty = {}
    seen_lines = set()
    for ln in plan_lines:
        k = (ln["product"], ln["supplier"])
        if k in seen_lines:
            fail("V2_integral_bound_offered", f"duplicate plan line for {k}")
            continue
        seen_lines.add(k)
        x = ln["x"]
        if k not in off:
            fail("V2_integral_bound_offered", f"pair {k} not offered")
            continue
        if not _int(x) or x < 0:
            fail("V2_integral_bound_offered", f"{k} x={x} not a non-negative integer")
            continue
        o = off[k]
        p = prod[k[0]]
        hi_dem = sum(p["demand"]["high"])
        on_hand = sum(l["qty"] for l in p.get("lots") or [] if l["exp"] >= 0)
        beta = (o.get("bonus") or {}).get("beta") or 0
        top = max(hi_dem - on_hand, o["moq"], o["tiers"][-1]["b"], beta, 0)
        bound = o["mult"] * ((top + o["mult"] - 1) // o["mult"])
        if x > bound:
            fail("V2_integral_bound_offered", f"{k} x={x} > bound {bound}")
        if x % o["mult"] != 0:
            fail("V3_multiple", f"{k} x={x} not a multiple of {o['mult']}")
        if 0 < x < o["moq"]:
            fail("V4_moq", f"{k} x={x} below MOQ {o['moq']}")
        if x > 0:
            qty[k] = qty.get(k, 0) + x

    def unit_price(o, x):
        pr = None
        for t in o["tiers"]:
            if t["b"] <= x:
                pr = t["price"]
        return pr

    pay = {s: 0 for s in sup}
    for k, x in qty.items():
        pay[k[1]] += unit_price(off[k], x) * x
    spend = sum(pay.values())
    for s, v in pay.items():
        if v > 0 and v < sup[s]["V"]:
            fail("V7_min_value", f"{s} spends {v} < minimum {sup[s]['V']}")
    if spend > I["budget"]:
        fail("V8_budget", f"spend {spend} > budget {I['budget']}")
    K0, r = Q(I["K0"]), Q(I["r"])

    def arrive(s, lvl):
        return sup[s]["lead"] + (sup[s]["delay"] if lvl == "late" else 0)

    def payday(s, lvl):
        if sup[s]["term"] < 0:
            d = sup[s]["lead"] + sup[s]["term"]
        else:
            d = arrive(s, lvl) + sup[s]["term"]
        return min(max(d, 0), T - 1)

    peak = Q(0)
    for lvl in LL:
        for day in range(T):
            due = sum(v for s, v in pay.items() if v > 0 and payday(s, lvl) <= day)
            allow = K0 + r * day
            if due > allow:
                fail("V9_cash", f"{lvl} day {day}: due {due} > allowance {allow}")
                break
            if due > 0:
                peak = max(peak, due / allow if allow > 0 else Q(10 ** 9))
    wd = {k: Q(I["weights"]["demand"][k]) for k in DL}
    wl = {k: Q(I["weights"]["lead"][k]) for k in LL}
    # replay
    E = {"Uv": Q(0), "Wv": Q(0), "U": Q(0), "W": Q(0), "credit": Q(0), "Qnew": Q(0), "sod": Q(0)}
    per = {}
    for p in I["products"]:
        i = p["id"]
        kappa = off[(i, first_sup[i])]["tiers"][0]["price"] if i in first_sup else 0
        cap = Q(30 * sum(p["demand"]["base"]), T)
        for dl in DL:
            for ll in LL:
                wt = wd[dl] * wl[ll]
                # lots: [expiry, tiebreak, remaining, arrival, new?]
                lots = []
                for j, lot in enumerate(p.get("lots") or []):
                    if lot["qty"] > 0:
                        lots.append([lot["exp"], (0, j, 0), lot["qty"], 0, False])
                for (pi, s), x in qty.items():
                    if pi != i:
                        continue
                    o = off[(pi, s)]
                    a = arrive(s, ll)
                    lots.append([a + o["life"] - 1, (1, sorder.index(s), 0), x, a, True])
                    bn = o.get("bonus")
                    if bn and bn.get("beta"):
                        free = bn["phi"] * (x // bn["beta"])
                        if free:
                            lots.append([a + bn["life_free"] - 1, (1, sorder.index(s), 1), free, a, True])
                lots.sort(key=lambda z: (z[0], z[1]))
                lost = newsold = so_days = 0
                for day in range(T):
                    want = p["demand"][dl][day]
                    for z in lots:
                        if want == 0:
                            break
                        if z[3] <= day <= z[0] and z[2] > 0:
                            take = min(z[2], want)
                            z[2] -= take
                            want -= take
                            if z[4]:
                                newsold += take
                    if want:
                        lost += want
                        so_days += 1
                waste = carry = 0
                for z in lots:
                    remaining_life = z[0] + 1 - T
                    if remaining_life >= 14:
                        carry += z[2]
                    else:
                        waste += z[2]
                per[(i, dl, ll)] = (lost, waste, carry, newsold, so_days)
                E["Uv"] += wt * p["retail"] * lost
                E["Wv"] += wt * kappa * waste
                E["U"] += wt * lost
                E["W"] += wt * waste
                E["Qnew"] += wt * newsold
                E["sod"] += wt * so_days
                E["credit"] += wt * Q(kappa, 2) * min(Q(carry), cap)
    cost = spend - E["credit"]
    result = {"outlay": spend, "EUv": E["Uv"], "EWv": E["Wv"], "EU": E["U"], "EW": E["W"],
              "credit": E["credit"], "cost": cost, "EQnew": E["Qnew"],
              "stockout_days": E["sod"] / len(I["products"]), "peak_cash": peak}
    if claims is not None:
        for k in ("outlay", "EUv", "EWv", "EU", "EW", "credit", "cost", "EQnew", "stockout_days", "peak_cash"):
            if Q(claims[k]) != result[k]:
                fail("V12_outcomes", f"{k}: claimed {claims[k]} != {result[k]}")
        for row in claims.get("per_product", []):
            got = per.get((row["product"], row["demand"], row["lead"]))
            want = (row["U"], row["W"], row["SC"], row["Qnew"], row["stockout_days"])
            if got != want:
                fail("V11_replay", f"{row['product']}/{row['demand']}/{row['lead']}: claimed {want} != {got}")
        cv = claims.get("violations") or []
        hard_fail = not all(checks[c] for c in ("V2_integral_bound_offered", "V3_multiple", "V4_moq",
                                                 "V7_min_value", "V8_budget", "V9_cash"))
        if bool(cv) != hard_fail:
            findings.append(f"violation-claim mismatch: evaluator {len(cv)} vs validator hard_fail={hard_fail}")
            checks["V12_outcomes"] = False
        lines = {(l["product"], l["supplier"]): l["x"] for l in plan_lines if _int(l.get("x")) and l["x"] > 0 and (l["product"], l["supplier"]) in off}
        pc = claims.get("price_claims")
        if pc is not None and {(pl["product"], pl["supplier"]): pl["x"] for pl in pc} != lines:
            fail("V5_price", "price claims do not match the plan lines")
        fc = claims.get("free_claims")
        if fc is not None and any(lines.get((bc["product"], bc["supplier"])) != bc["x"] for bc in fc):
            fail("V6_bonus", "free claims do not match the plan lines")
        for pl in claims.get("price_claims", []):
            k = (pl["product"], pl["supplier"])
            if k in off and unit_price(off[k], pl["x"]) * pl["x"] != pl["outlay"]:
                fail("V5_price", f"{k}: claimed outlay {pl['outlay']}")
        for bc in claims.get("free_claims", []):
            k = (bc["product"], bc["supplier"])
            bn = off[k].get("bonus") or {}
            exp_free = bn.get("phi", 0) * (bc["x"] // bn["beta"]) if bn.get("beta") else 0
            if bc["free"] != exp_free or ("life_free" in bc and bc["life_free"] != bn.get("life_free")):
                fail("V6_bonus", f"{k}: claimed free {bc}")
    status = "PASS" if all(checks.values()) else "FAIL"
    if status == "PASS" and claims is None:
        status = "PASS_CONSTRAINTS_ONLY"  # outcomes, price and bonus not cross-checked without claims
    out = {k: str(v) for k, v in result.items()}
    return {"status": status, "checks": checks, "findings": findings[:50], "recomputed": out}
