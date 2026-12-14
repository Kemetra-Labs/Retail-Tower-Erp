"""RT-1605 hardening tests for the decision engine (fuzz, properties, brute force, mutants, determinism).
usage: python tests_engine.py [fuzz N] [brute N [exact] [loss] [light]] [mutants] [determinism]
  light: the engine skips the HS portfolio (portfolio=False); use with exact
  loss: the brute-force sweep runs the engine and the exhaustive search under objective "loss"
"""
import copy, itertools, json, os, random, subprocess, sys, time
from fractions import Fraction as Q
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import core, validator, engine
import methods as M
from core import Model, Refused, evaluate, plan_to_json

W = {"demand": {"low": "1/4", "base": "1/2", "high": "1/4"}, "lead": {"nominal": "4/5", "late": "1/5"}}


def rand_instance(rng, small=False):
    T = rng.choice([1, 2, 5, 12, 30]) if not small else rng.choice([10, 14, 21])
    nP = rng.randint(1, 3) if not small else rng.randint(2, 3)
    nS = rng.randint(1, 3) if not small else 2
    ser = lambda: [rng.choice([0, 0, 1, 2, 5]) for _ in range(T)]
    prods = []
    for i in range(nP):
        b = ser()
        prods.append({"id": f"P{i}", "retail": rng.choice([1, 50, 1300]), "R": 0, "S": 0,
                      "lots": [{"qty": rng.choice([0, 3, 20]), "exp": rng.choice([-5, 0, 3, T - 1, T + 5, T + 40])}
                               for _ in range(rng.randint(0, 2))],
                      "demand": {"low": [max(0, v - rng.randint(0, 1)) for v in b], "base": b,
                                 "high": [v + rng.randint(0, 2) for v in b]}})
    sups = [{"id": f"S{j}", "V": rng.choice([0, 0, 500, 5000]), "term": rng.choice([-3, 0, 0, 7, 30]),
             "lead": rng.choice([0, 1, 3, T + 2]), "delay": rng.choice([0, 2, 5])} for j in range(nS)]
    offers = []
    for p in prods:
        for s in sups:
            if rng.random() < 0.75:
                t = [{"b": 0, "price": rng.choice([10, 100, 1000])}]
                if rng.random() < .5 and t[0]["price"] > 1:
                    t.append({"b": rng.choice([5, 12, 50]), "price": t[0]["price"] - rng.randint(1, t[0]["price"] // 5 + 1)})
                bn = rng.choice([None, None, {"beta": 10, "phi": 2, "life_free": rng.choice([1, 5])}, {"beta": 0, "phi": 0}])
                if bn and bn.get("beta"):
                    bn["life_free"] = min(bn["life_free"], 60)
                life = rng.choice([1, 5, 20, 60])
                if bn and bn.get("beta"):
                    bn["life_free"] = min(bn["life_free"], life)
                offers.append({"product": p["id"], "supplier": s["id"], "currency": "EGP", "tiers": t,
                               "moq": rng.choice([0, 0, 5, 40]) if not small else rng.choice([0, 6]),
                               "mult": rng.choice([1, 1, 6, 10]) if not small else rng.choice([6, 10]),
                               "life": life, "bonus": bn})
    if not offers:
        offers.append({"product": "P0", "supplier": "S0", "currency": "EGP", "tiers": [{"b": 0, "price": 100}],
                       "moq": 0, "mult": 6, "life": 20, "bonus": None})
    return {"id": "F", "T": T, "currency": "EGP", "products": prods, "suppliers": sups, "offers": offers,
            "budget": (rng.choice([0, 100, 5000, 10 ** 7]) if not small else rng.choice([3000, 8000, 20000, 10 ** 7])),
            "K0": (rng.choice([0, 50, 5000, 10 ** 7]) if not small else rng.choice([1000, 5000, 10 ** 7])),
            "r": rng.choice(["0/1", "100/1", "1/2"]), "weights": copy.deepcopy(W)}


MUTATIONS = [
    lambda I, r: I["offers"][0].__setitem__("bonus", {}),
    lambda I, r: I.__setitem__("T", True),
    lambda I, r: I["products"].append(dict(I["products"][0], id=None)),
    lambda I, r: I["suppliers"][0].__setitem__("id", 7),
    lambda I, r: I["offers"][0]["tiers"][0].__setitem__("price", 10.5),
    lambda I, r: I["offers"][0]["tiers"][0].__setitem__("price", float("nan")),
    lambda I, r: I["products"][0].__setitem__("retail", True),
    lambda I, r: I["products"][0].__setitem__("retail", "1300"),
    lambda I, r: I.__setitem__("budget", "5000"),
    lambda I, r: I.__setitem__("budget", 5000.0),
    lambda I, r: I.__setitem__("K0", None),
    lambda I, r: I.__setitem__("r", 0.5),
    lambda I, r: I["weights"]["lead"].update({"nominal": "2/3", "late": "1/3"}),
    lambda I, r: I["weights"].pop("lead"),
    lambda I, r: I.__setitem__("offers", []),
    lambda I, r: I.__setitem__("products", []),
    lambda I, r: I.__setitem__("suppliers", {}),
    lambda I, r: I["products"][0].pop("lots", None),
    lambda I, r: I["offers"][0].pop("bonus", None),
    lambda I, r: I["products"][0].__setitem__("lots", [{"qty": 2.5, "exp": 3}]),
    lambda I, r: I["products"][0].__setitem__("lots", [{"qty": True, "exp": 3}]),
    lambda I, r: I["suppliers"][0].__setitem__("lead", "3"),
    lambda I, r: I["offers"][0].__setitem__("mult", 0),
    lambda I, r: I["offers"][0].__setitem__("moq", -6),
    lambda I, r: I["products"][0]["demand"]["base"].append(1),
    lambda I, r: I["products"][0]["demand"].__setitem__("low", None),
    lambda I, r: I.__setitem__("T", 0),
    lambda I, r: I.__setitem__("currency", "USD"),
    lambda I, r: I["offers"][0].__setitem__("tiers", [{"b": 0, "price": 10}, {"b": 0, "price": 9}]),
    lambda I, r: I["offers"].append(copy.deepcopy(I["offers"][0])),
    lambda I, r: I["offers"][0].__setitem__("bonus", {"beta": 10, "phi": 0}),
    lambda I, r: I["offers"][0].__setitem__("bonus", {"beta": 10, "phi": 2, "life_free": 10 ** 6}),
    lambda I, r: I.__setitem__("weights", "x"),
    lambda I, r: I["products"][0].__setitem__("demand", [1, 2]),
]


def fuzz(n, seed0=1):
    """Every input: core, validator and engine agree on refused/accepted; engine never raises;
    every engine plan passes the full validator (with claims)."""
    st = {"accepted": 0, "refused": 0, "mismatch": [], "crash": [], "bad_plan": [], "no_safe_plan": [],
          "anytime_milp_missing": [], "anytime_milp_ran": 0}
    for sd in range(seed0, seed0 + n):
        rng = random.Random(sd)
        I = rand_instance(rng)
        if rng.random() < 0.5:
            try:
                rng.choice(MUTATIONS)(I, rng)
            except Exception:
                pass
        try:
            Model(I); cr = None
        except Refused as e:
            cr = e.code
        except Exception as e:
            st["crash"].append((sd, "Model", repr(e)[:80])); continue
        vr = validator.validate(I, [], None)
        if (cr is None) != (vr["status"] != "REFUSED"):
            st["mismatch"].append((sd, cr, vr.get("reason")))
        mode = {0: {"objective": "lex", "exact_stage": True, "mip_time": 5.0},
                1: {"objective": "lex", "deadline_s": 1.0}, 2: {"objective": "lex"},
                3: {"exact_stage": True, "mip_time": 5.0}, 4: {"deadline_s": 1.0},
                5: {"exact_stage": True, "mip_time": 5.0, "portfolio": False},
                6: {"exact_stage": True, "mip_time": 5.0, "portfolio": False, "deadline_s": 2.0},
                # anytime light path with enough budget to reach the MILP stage (6 is the short-budget fallback)
                7: {"exact_stage": True, "mip_time": 5.0, "portfolio": False, "deadline_s": 10.0}}.get(sd % 10, {})
        st.setdefault("modes", {}).setdefault(str(sorted(mode)), 0)
        st["modes"][str(sorted(mode))] += 1
        try:
            r = engine.decide(I, **mode)
        except Exception as e:
            st["crash"].append((sd, "decide", repr(e)[:80])); continue
        if cr:
            st["refused"] += 1
            if r["status"] != "REFUSED":
                st["bad_plan"].append((sd, "plan on refused input"))
            continue
        st["accepted"] += 1
        if r["status"] != "PLAN":
            st["no_safe_plan"].append(sd); continue
        m = Model(I)
        plan = {(l["product"], l["supplier"]): l["x"] for l in r["plan"]}
        ev = evaluate(m, plan)
        v = validator.validate(I, r["plan"], ev)
        if v["status"] != "PASS" or ev["violations"]:
            st["bad_plan"].append((sd, v["findings"][:2]))
        if sd % 10 == 7:  # the MILP stage must have run within the deadline
            if isinstance(r["info"].get("milp"), dict):
                st["anytime_milp_ran"] += 1
            else:
                st["anytime_milp_missing"].append(sd)
    return st


def brute(m):
    pairs = list(m.offers)
    doms = [m.domain(*p) for p in pairs]
    n = 1
    for d in doms:
        n *= len(d)
    if n > 50000:
        return None
    best, minu = None, None
    for vec in itertools.product(*doms):
        plan = {p: x for p, x in zip(pairs, vec) if x}
        if not m.shared_ok(m.plan_outlays(plan)):
            continue
        e = core.evaluate(m, plan)
        k = M.key3(e["u20"], e["w20"], Q(e["cost"]))
        minu = e["u20"] if minu is None else min(minu, e["u20"])
        if best is None or k < best[0]:
            best = (k, plan, minu)
    return (best[0], best[1], minu) if best else None


def brute_sweep(n, seed0=50000):
    """decide vs exhaustive search on random tiny instances (no domain filter beyond 50k plans);
    checks: never better than the optimum (evaluator sanity), optimality rate, certificate validity."""
    st = {"tested": 0, "optimal": 0, "subopt": [], "better_than_opt": [], "lb_invalid": [], "skipped": 0}
    for sd in range(seed0, seed0 + n):
        rng = random.Random(sd)
        I = rand_instance(rng, small=True)
        try:
            m = Model(I)
        except Refused:
            st["skipped"] += 1; continue
        b = brute(m)
        if b is None:
            st["skipped"] += 1; continue
        r = engine.decide(I, exact_stage=EXACT, objective=OBJ, portfolio=not LIGHT)
        st["tested"] += 1
        st["nonempty_opt"] = st.get("nonempty_opt", 0) + (1 if b[1] else 0)
        st["binding"] = st.get("binding", 0) + (0 if m.shared_ok(m.plan_outlays(
            M.flatten({pid: min(M.candidates(m, pid)[0], key=lambda c: M.lex(c[1]))[0] for pid in m.pids}))) else 1)
        k = M.key3(r["eval"]["u20"], r["eval"]["w20"], Q(r["eval"]["cost"]))
        if k < b[0]:
            st["better_than_opt"].append(sd)
        elif k == b[0]:
            st["optimal"] += 1
        else:
            gap = (k[0] - b[0][0], k[1] - b[0][1], float(k[2] - b[0][2]))
            st["subopt"].append((sd, gap))
        c = r.get("certificate") or {}
        if c.get("EUv_lower_bound") is not None and Q(c["EUv_lower_bound"]) > Q(b[2], 20):  # b[2]: minimum lost sales over all feasible plans
            st["lb_invalid"].append(sd)
        llb = (r.get("info") or {}).get("loss_lower_bound_20")
        if llb is not None and llb > float(b[0][0]) + 1e-9 * abs(float(b[0][0])) + 1e-6:
            st.setdefault("loss_lb_invalid", []).append(sd)
        # every exactness claim must hold against the exhaustive optimum
        u = r["eval"]["u20"]
        for flag, ok in (("exact_L1", u == b[2]), ("exact_L1_L2", k[:2] == b[0][:2]), ("exact_lex", k == b[0]),
                         ("exact_loss", k[0] == b[0][0])):
            if c.get(flag):
                st.setdefault("claims", {}).setdefault(flag, 0)
                st["claims"][flag] += 1
                if not ok:
                    st.setdefault("false_claims", []).append((sd, flag))
    return st


def mutants():
    """Break the validator on purpose; the adversarial suite plus random-plan claims must catch each mutant."""
    src = open(os.path.join(HERE, "validator.py")).read()
    muts = {
        "carry_threshold_13": ("if remaining_life >= 14:", "if remaining_life >= 13:"),
        "no_late_cash": ('for lvl in LL:\n        for day in range(T):', 'for lvl in LL[:1]:\n        for day in range(T):'),
        "no_free_lots": ("if free:\n", "if False and free:\n"),
        "list_price_always": ("            if t[\"b\"] <= x:\n                pr = t[\"price\"]", "            if t[\"b\"] <= 0:\n                pr = t[\"price\"]"),
        "no_moq": ("if 0 < x < o[\"moq\"]:", "if False:"),
        "no_budget": ("if spend > I[\"budget\"]:", "if False:"),
        "no_min_value": ("if v > 0 and v < sup[s][\"V\"]:", "if False:"),
        "fefo_reversed": ("lots.sort(key=lambda z: (z[0], z[1]))", "lots.sort(key=lambda z: (-z[0], z[1]))"),
        "payday_no_delay": ('d = arrive(s, lvl) + sup[s]["term"]', 'd = sup[s]["lead"] + sup[s]["term"]'),
    }
    import types, suites
    results = {}
    fx = os.path.join(HERE, "fx")
    suites.FX = fx
    insts = [json.load(open(f"{fx}/M{s}.json")) for s in (1001, 1003, 1016)] + \
            [json.load(open(f"{fx}/S{k}.json")) for k in range(1, 6)]
    plans = []
    for I in insts:
        m = Model(I)
        for meth in ("B3", "B2p"):
            p, _ = M.METHODS[meth](m)
            plans.append((I, m, p))
    # targeted inputs: remaining life exactly 13/14 at the horizon; MOQ, budget and minimum-value breaches
    S1 = json.load(open(f"{fx}/S1.json"))
    k = ("P001", "S1")
    for life in (73, 74):
        I = copy.deepcopy(S1); I["offers"][0]["life"] = life; I["offers"][0]["bonus"] = None
        plans.append((I, Model(I), {k: 150}))
    I = copy.deepcopy(S1); I["offers"][0]["moq"] = 100; I["offers"][0]["bonus"] = None
    plans.append((I, Model(I), {k: 60}))
    I = copy.deepcopy(S1); I["budget"] = 50000
    plans.append((I, Model(I), {k: 60}))
    I = copy.deepcopy(S1); I["suppliers"][0]["V"] = 70000
    plans.append((I, Model(I), {k: 60}))
    # cash breaches with a payment delay, so the late-payment scenario changes the reported peak
    # (independent validator counterexample; the H6 verdict itself is decided by the nominal scenario)
    I = copy.deepcopy(S1); I["suppliers"][0].update(term=0, lead=0, delay=3); I["K0"] = 1000; I["r"] = "30000/1"
    plans.append((I, Model(I), {k: 60}))
    I = copy.deepcopy(S1); I["suppliers"][0].update(term=0, lead=3, delay=3); I["K0"] = 0; I["r"] = "12000/1"
    plans.append((I, Model(I), {k: 60}))

    def outcome(vmod, I, p, claims):
        r = vmod.validate(I, plan_to_json(p), claims)
        return (r["status"], tuple(sorted(c for c, ok in r["checks"].items() if not ok)))
    for name, (a, b) in muts.items():
        assert a in src, name
        mod = types.ModuleType("vmut")
        exec(compile(src.replace(a, b, 1), "vmut", "exec"), mod.__dict__)
        killed = False
        for I, m, p in plans:
            ev = evaluate(m, p)
            for claims in (ev, None):
                if outcome(mod, I, p, claims) != outcome(validator, I, p, claims):
                    killed = True
                    break
            if killed:
                break
        results[name] = "KILLED" if killed else "SURVIVED"
    return results


def determinism():
    code = ("import json,sys; sys.path.insert(0,%r); from engine import decide; "
            "print(json.dumps(decide(json.load(open(%r)))['plan'], sort_keys=True))")
    outs = []
    for seed in ("0", "12345"):
        env = dict(os.environ, PYTHONHASHSEED=seed)
        o = subprocess.run([sys.executable, "-c", code % (HERE, os.path.join(HERE, "fx", "M1007.json"))],
                           capture_output=True, text=True, env=env).stdout.strip().splitlines()[-1]
        outs.append(o)
    return {"identical": outs[0] == outs[1]}


EXACT = bool(os.environ.get("EXACT")) or "exact" in sys.argv[1:]
LIGHT = "light" in sys.argv[1:]
OBJ = "loss" if (os.environ.get("OBJECTIVE") == "loss" or "loss" in sys.argv[1:]) else "lex"


if __name__ == "__main__":
    args = sys.argv[1:]
    out = {}
    t = time.time()
    if "fuzz" in args:
        out["fuzz"] = fuzz(int(args[args.index("fuzz") + 1]))
    if "brute" in args:
        with M.objective(OBJ):  # the exhaustive search ranks plans under the same objective
            out["brute"] = brute_sweep(int(args[args.index("brute") + 1]))
        out["brute"]["objective"] = OBJ
    if "mutants" in args:
        out["mutants"] = mutants()
    if "determinism" in args:
        out["determinism"] = determinism()
    out["wall_s"] = round(time.time() - t, 1)
    json.dump(out, open(os.path.join(HERE, "out_tests_" + "_".join(a for a in args if not a.isdigit()) + ".json"), "w"),
              indent=1, default=str)
    for k, v in out.items():
        if isinstance(v, dict):
            print(k, {kk: (vv if not isinstance(vv, list) else (len(vv), vv[:5])) for kk, vv in v.items()})
        else:
            print(k, v)
