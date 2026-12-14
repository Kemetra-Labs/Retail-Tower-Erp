"""RT-1605 correctness suites: refusal parity, adversarial validator cases, S hand answers, T brute force."""
import copy, itertools, json, sys
from fractions import Fraction
import core
from core import Model, Refused, evaluate, plan_to_json
import validator
from methods import METHODS, lex
import milp

FX = sys.argv[1] if len(sys.argv) > 1 else "fx"


def claims_of(ev):
    return ev


def refusal_suite():
    base = json.load(open(f"{FX}/S1.json"))
    muts = []

    def mut(name, f):
        I = copy.deepcopy(base); f(I); muts.append((name, I))
    mut("product_id_missing", lambda I: I["products"].append(dict(I["products"][0], id=None)))
    mut("supplier_id_missing", lambda I: I["suppliers"][0].pop("id"))
    mut("price_missing", lambda I: I["offers"][0]["tiers"][0].__setitem__("price", None))
    mut("price_zero", lambda I: I["offers"][0]["tiers"][0].__setitem__("price", 0))
    mut("price_negative_tier", lambda I: I["offers"][0]["tiers"][1].__setitem__("price", -5))
    mut("moq_missing", lambda I: I["offers"][0].__setitem__("moq", None))
    mut("mult_missing", lambda I: I["offers"][0].__setitem__("mult", None))
    mut("mult_zero", lambda I: I["offers"][0].__setitem__("mult", 0))
    mut("lead_missing", lambda I: I["suppliers"][0].__setitem__("lead", None))
    mut("delay_missing", lambda I: I["suppliers"][0].__setitem__("delay", None))
    mut("life_missing", lambda I: I["offers"][0].__setitem__("life", None))
    mut("term_missing", lambda I: I["suppliers"][0].__setitem__("term", None))
    mut("V_missing", lambda I: I["suppliers"][0].__setitem__("V", None))
    mut("retail_missing", lambda I: I["products"][0].__setitem__("retail", None))
    mut("R_missing", lambda I: I["products"][0].__setitem__("R", None))
    mut("S_missing", lambda I: I["products"][0].__setitem__("S", None))
    mut("demand_missing", lambda I: I["products"][0]["demand"].pop("high"))
    mut("demand_short", lambda I: I["products"][0]["demand"]["base"].pop())
    mut("demand_negative", lambda I: I["products"][0]["demand"]["low"].__setitem__(3, -1))
    mut("stock_negative", lambda I: I["products"][0]["lots"][0].__setitem__("qty", -1))
    mut("currency_instance", lambda I: I.__setitem__("currency", "USD"))
    mut("currency_offer", lambda I: I["offers"][0].__setitem__("currency", "USD"))
    mut("tier_b0", lambda I: I["offers"][0]["tiers"][0].__setitem__("b", 5))
    mut("tier_nonmonotone_price", lambda I: I["offers"][0]["tiers"][1].__setitem__("price", 1000))
    mut("tier_nonmonotone_b", lambda I: I["offers"][0]["tiers"][1].__setitem__("b", 0))
    mut("free_life_gt_life", lambda I: I["offers"][0]["bonus"].__setitem__("life_free", 41))
    mut("bonus_half", lambda I: I["offers"][0]["bonus"].__setitem__("phi", 0))
    mut("bonus_negative", lambda I: I["offers"][0]["bonus"].update({"beta": -100, "phi": -10}))
    mut("duplicate_offer", lambda I: I["offers"].append(copy.deepcopy(I["offers"][0])))
    mut("unknown_product", lambda I: I["offers"][0].__setitem__("product", "PX"))
    mut("unknown_supplier", lambda I: I["offers"][0].__setitem__("supplier", "SX"))
    mut("weights_sum", lambda I: I["weights"]["demand"].__setitem__("low", "1/3"))
    mut("budget_missing", lambda I: I.__setitem__("budget", None))
    mut("budget_negative", lambda I: I.__setitem__("budget", -1))
    mut("K0_negative", lambda I: I.__setitem__("K0", -1))
    mut("r_negative", lambda I: I.__setitem__("r", "-1/2"))
    rows = []
    ok = 0
    for name, I in muts:
        try:
            Model(I)
            mstat = "PLANNED"
        except Refused as e:
            mstat = "REFUSED:" + e.code
        v = validator.validate(I, [], None)
        vstat = v["status"] + (":" + v.get("reason", "") if v["status"] == "REFUSED" else "")
        parity = mstat.startswith("REFUSED") and vstat.startswith("REFUSED")
        ok += parity
        rows.append({"case": name, "methods": mstat, "validator": vstat, "parity": parity})
    # controls must be accepted by both
    for k in ("S1", "S4"):
        I = json.load(open(f"{FX}/{k}.json"))
        Model(I)
        assert validator.validate(I, [], None)["status"] != "REFUSED"
    return {"passed": ok, "total": len(muts), "rows": rows}


def adversarial_suite():
    """Each case: (name, instance, plan, claims-mutator). Validator must FAIL or REFUSE."""
    S1 = json.load(open(f"{FX}/S1.json"))
    out = []

    def run(name, I, plan, tamper=None):
        try:
            m = Model(I)
            ev = evaluate(m, plan)
            if tamper:
                tamper(ev)
            v = validator.validate(I, plan_to_json(plan), ev)
        except Refused:
            v = validator.validate(I, plan_to_json(plan), None)
        rejected = v["status"] in ("FAIL", "REFUSED")
        out.append({"case": name, "status": v["status"], "rejected": rejected,
                    "why": (v.get("reason") or "; ".join(v["findings"][:2]))})

    k = ("P001", "S1")
    I = copy.deepcopy(S1); I["offers"][0]["moq"] = 500
    run("A1_moq_above_demand_order_below", I, {k: 60})
    I = copy.deepcopy(S1); I["offers"][0]["mult"] = 12
    run("A2_not_multiple", I, {k: 62})
    # A3 bonus units given paid shelf life: buy 10 get 5, free life 5, 40 paid
    I = copy.deepcopy(S1); I["offers"][0]["bonus"] = {"beta": 10, "phi": 5, "life_free": 5}
    I["products"][0]["lots"] = []

    def tamper3(ev):
        ev["EW"] = "0"; ev["EWv"] = "0"
        for r in ev["per_product"]:
            r["W"] = 0
        ev["free_claims"] = [{"product": "P001", "supplier": "S1", "x": 40, "free": 20, "life_free": 40}]
    run("A3_bonus_given_paid_life", I, {k: 40}, tamper3)
    I = copy.deepcopy(S1); I["offers"][0]["moq"] = 50; I["budget"] = 10000; I["K0"] = 10000
    run("A4_budget_below_every_moq", I, {k: 50})
    I = copy.deepcopy(S1); I["suppliers"][0]["term"] = None
    run("A5_missing_terms", I, {k: 60})
    I = copy.deepcopy(S1); I["products"][0]["lots"][0]["qty"] = -3
    run("A6_negative_stock", I, {k: 60})
    I = copy.deepcopy(S1); I["offers"][0]["currency"] = "USD"
    run("A7_currency_mismatch", I, {k: 60})
    I = copy.deepcopy(S1); I["suppliers"][0]["term"] = 0; I["suppliers"][0]["lead"] = 3
    I["suppliers"][0]["delay"] = 3; I["budget"] = 100000; I["K0"] = 0; I["r"] = "12000/1"
    run("A8_cash_breached_nominal_only", I, {k: 60})
    I = copy.deepcopy(S1); I["suppliers"][0]["V"] = 100000
    run("A9_supplier_below_min_value", I, {k: 60})
    I = copy.deepcopy(S1)
    run("A10_pair_not_offered", I, {("P001", "S9"): 10})

    def tamper11(ev):
        ev["price_claims"] = [{"product": "P001", "supplier": "S1", "x": 110, "outlay": 99000}]
        ev["outlay"] = 99000; ev["cost"] = "99000"
    run("A11_tier_price_claimed_below_breakpoint", copy.deepcopy(S1), {k: 110}, tamper11)

    def tamper12(ev):
        ev["EU"] = "30"; ev["EUv"] = str(Fraction(ev["EUv"]) - 13000)
    run("A12_lost_sales_understated", copy.deepcopy(S1), {k: 60}, tamper12)
    # control: valid plan with honest claims must PASS
    m = Model(S1)
    ev = evaluate(m, {k: 60})
    ctrl = validator.validate(S1, plan_to_json({k: 60}), ev)["status"]
    return {"rejected": sum(r["rejected"] for r in out), "total": len(out), "control": ctrl, "rows": out}


def s_suite():
    hand = json.load(open(f"{FX}/S_hand_answers.json"))
    rows = []
    for k, h in sorted(hand.items()):
        I = json.load(open(f"{FX}/{k}.json"))
        m = Model(I)
        row = {"case": k}
        for name in ("B2", "B2p", "B3", "HS"):
            plan, _ = METHODS[name](m)
            ev = evaluate(m, plan)
            row[name] = (ev["cost"] == str(h["cost"]) and ev["EU"] == h["EU"] and ev["EW"] == h["EW"])
        for name, daily in (("M1", True), ("M1p", False)):
            plan, info = milp.solve(m, daily=daily)
            ev = evaluate(m, plan)
            row[name] = (ev["cost"] == str(h["cost"]) and ev["EU"] == h["EU"] and ev["EW"] == h["EW"])
        hp = {("P001", "S1"): h["x"]}
        ev = evaluate(m, hp)
        row["validator_on_hand_plan"] = validator.validate(I, plan_to_json(hp), ev)["status"]
        rows.append(row)
    return rows


def brute_force(m):
    pairs = list(m.offers)
    doms = [m.domain(*p) for p in pairs]
    best = None
    for vec in itertools.product(*doms):
        plan = {p: x for p, x in zip(pairs, vec) if x}
        if not m.shared_ok(m.plan_outlays(plan)):
            continue
        key = _plan_lex(m, plan)
        if best is None or key < best[0]:
            best = (key, plan)
    return best


def _plan_lex(m, plan):
    u = w = 0
    c = Fraction(0)
    for pid in m.pids:
        xs = {s: plan.get((pid, s), 0) for s in m.poffers[pid] if plan.get((pid, s), 0)}
        po = m.product_outcome(pid, xs)
        u += po["u20"]; w += po["w20"]; c += po["cost"]
    return (u, w, c)


def t_suite(max_seed=3400):
    """Select 20 T seeds from 3001 upward. v4 classification: a seed is 'B2-exact-claim' when B2's own
    unconstrained plan is feasible. The v2 classification (slack at the brute-force optimum) is kept too."""
    sel = {"nonbinding_v2": [], "binding_v2": []}
    rows = []
    skipped = 0
    for seed in range(3001, max_seed):
        if len(sel["nonbinding_v2"]) >= 10 and len(sel["binding_v2"]) >= 10:
            break
        I = json.load(open(f"{FX}/Tcand{seed}.json"))
        m = Model(I)
        if any(len(m.domain(*p)) > 4 for p in m.offers):
            skipped += 1
            continue
        key, bplan = brute_force(m)
        so = m.plan_outlays(bplan)
        slack = all(m.sup[s]["V"] == 0 for s in m.sids) and sum(so.values()) < m.B and m.cash_excess(so) < 0
        cls = "nonbinding_v2" if slack else "binding_v2"
        if len(sel[cls]) >= 10:
            continue
        sel[cls].append(seed)
        row = {"seed": seed, "class_v2": cls}
        for name in ("B2", "B2p", "HS", "B3"):
            plan, info = METHODS[name](m)
            ev = evaluate(m, plan)
            row[name] = (core.lexkey(ev) == key) if not ev["violations"] else False
            if name == "B2p":
                row["B2p_exact_claim"] = info["exact_claim"]
        for name, daily in (("M1", True), ("M1p", False)):
            plan, info = milp.solve(m, daily=daily, gap0=True, l3_gap=0.0)
            ev = evaluate(m, plan)
            # level 3 gap 0 for T (overrides §13): exact lexicographic comparison, no tolerance
            row[name] = (core.lexkey(ev) == key) if not ev["violations"] else False
        import engine
        # T checks lexicographic optimality, so the engine runs under objective "lex" here
        for name, kw in (("ENG", {"objective": "lex"}), ("ENGX", {"exact_stage": True, "objective": "lex"})):
            r = engine.decide(I, **kw)
            row[name] = r["status"] == "PLAN" and (r["eval"]["u20"], r["eval"]["w20"], Fraction(r["eval"]["cost"])) == key
        rows.append(row)
    return {"skipped": skipped, "selection": sel, "rows": rows}


if __name__ == "__main__":
    which = sys.argv[2] if len(sys.argv) > 2 else "all"
    res = {}
    if which in ("all", "refusal"):
        res["refusal"] = refusal_suite()
    if which in ("all", "adversarial"):
        res["adversarial"] = adversarial_suite()
    if which in ("all", "S"):
        res["S"] = s_suite()
    if which in ("all", "T"):
        res["T"] = t_suite()
    json.dump(res, open(f"out_{which}.json", "w"), indent=1, default=str)
