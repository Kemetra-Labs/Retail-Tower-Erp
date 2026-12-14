"""RT-1605 synthetic instance generator (protocol v2 §11 + v3 A3). Research-local.

Instances are plain JSON. Money in integer piastres, quantities in integer base units,
days as integers. r (cash allowance growth) is a rational string "num/den".
"""
import json, math, sys
from fractions import Fraction
import numpy as np

LEVELS = (("low", 0.7), ("base", 1.0), ("high", 1.3))
WEIGHTS = {"demand": {"low": "1/4", "base": "1/2", "high": "1/4"},
           "lead": {"nominal": "4/5", "late": "1/5"}}


def _loguni(rng, lo, hi):
    return float(math.exp(rng.uniform(math.log(lo), math.log(hi))))


def _tier_prices(rng, lst, K):
    bands = [(3, 5), (6, 10), (11, 15)]
    prices = [lst]
    for k in range(K):
        d = rng.uniform(*bands[k]) / 100.0
        p = int(round(lst * (1 - d)))
        p = min(p, prices[-1] - 1)
        prices.append(max(p, 1))
    return prices


def generate(case, seed, binding=None):
    rng = np.random.Generator(np.random.PCG64(seed))
    if case == "M":
        nP, nS, T = 20, 3, 28
        leads, terms, bonus_p = [2, 5, 10], [0, 15, 30], 0.2
    elif case == "C":
        nP, nS, T = 200, 5, 60
        leads, terms, bonus_p = [1, 3, 5, 7, 10], [-7, 0, 15, 30, 45], 0.4
    else:
        raise ValueError(case)
    if binding is None:
        binding = (seed % 1000) <= 15
    lead_perm = list(rng.permutation(leads))[:nS]
    suppliers = []
    for s in range(nS):
        V = 0 if case == "M" else int(round(rng.uniform(2000, 10000))) * 100
        suppliers.append({"id": f"S{s+1}", "V": V, "term": int(rng.choice(terms)),
                          "lead": int(lead_perm[s]), "delay": 3})
    products, offers = [], []
    for i in range(nP):
        rate = _loguni(rng, 0.2, 20.0)
        lst = int(round(_loguni(rng, 5, 200) * 100))
        retail = int(round(lst * rng.uniform(1.15, 1.40)))
        if case == "C" and rng.random() < 0.3:
            L = int(rng.integers(14, 31))
        else:
            L = int(rng.integers(30, 181))
        demand = {name: [int(v) for v in rng.poisson(rate * lv, T)] for name, lv in LEVELS}
        k = int(rng.integers(1, 4))
        sups = sorted(int(v) for v in rng.choice(nS, size=min(k, nS), replace=False))
        u = sups[0]
        ell = suppliers[u]["lead"]
        R = int(round(rate * (ell + 7)))
        S = int(round(rate * min(ell + 30, L)))
        stock_days = rng.uniform(0, 20)
        total = int(round(stock_days * rate))
        nl = int(rng.integers(1, 3))
        lots = []
        if total > 0:
            if nl == 2 and total >= 2:
                q1 = int(rng.integers(1, total))
                qs = [q1, total - q1]
            else:
                qs = [total]
            for q in qs:
                rem = int(rng.integers(1, L + 1))
                lots.append({"qty": q, "exp": rem - 1})
        pid = f"P{i+1:03d}"
        products.append({"id": pid, "retail": retail, "R": R, "S": S, "lots": lots,
                         "demand": demand, "rate": round(rate, 6), "list": lst, "life": L})
        for s in sups:
            n = int(rng.choice([1, 6, 12, 24]))
            moq = int(rng.integers(0, 5)) * n
            K = int(rng.integers(0, 4))
            bps = [0] + [n * b for b in (4, 10, 25)[:K]]
            prices = _tier_prices(rng, lst, K)
            bonus = None
            if rng.random() < bonus_p:
                beta = n * int(rng.choice([5, 10]))
                phi = max(1, int(round(beta * float(rng.choice([0.05, 0.10])))))
                lf = L if rng.random() < 0.5 else L // 2
                bonus = {"beta": beta, "phi": phi, "life_free": lf}
            offers.append({"product": pid, "supplier": f"S{s+1}", "currency": "EGP",
                           "tiers": [{"b": b, "price": p} for b, p in zip(bps, prices)],
                           "moq": moq, "mult": n, "bonus": bonus, "life": L})
    # budget
    need = 0
    for p in products:
        oh = sum(l["qty"] for l in p["lots"])
        need += p["list"] * max(0, sum(p["demand"]["base"]) - oh)
    need = max(need, 100)
    if binding:
        B = int(need * 6 // 10)
        if case == "M":
            K0, Kend = B * 3 // 10, B
        else:
            K0, Kend = B // 10, B * 8 // 10
    else:
        B = int(need * 12 // 10)
        K0, Kend = B, B
    r = Fraction(Kend - K0, T - 1)
    for p in products:
        del p["list"], p["life"]
    return {"id": f"{case}{seed}", "case": case, "seed": seed, "binding": bool(binding),
            "T": T, "currency": "EGP", "products": products, "suppliers": suppliers,
            "offers": offers, "budget": B, "K0": K0, "r": f"{r.numerator}/{r.denominator}",
            "weights": WEIGHTS}


def generate_T(seed):
    """Tiny 2x2 instances (v3 A3). Returns None when a pair has >4 feasible values."""
    rng = np.random.Generator(np.random.PCG64(seed))
    T = 28
    suppliers = []
    for s in range(2):
        V = 0 if rng.random() < 0.5 else int(rng.integers(20, 201)) * 100
        suppliers.append({"id": f"S{s+1}", "V": V, "term": int(rng.choice([0, 15, 30])),
                          "lead": int(rng.choice([2, 5, 10])), "delay": 3})
    products, offers = [], []
    need = 0
    for i in range(2):
        rate = _loguni(rng, 0.2, 1.5)
        lst = int(round(_loguni(rng, 5, 200) * 100))
        retail = int(round(lst * rng.uniform(1.15, 1.40)))
        L = int(rng.integers(30, 181))
        demand = {name: [int(v) for v in rng.poisson(rate * lv, T)] for name, lv in LEVELS}
        k = int(rng.integers(1, 3))
        sups = sorted(int(v) for v in rng.choice(2, size=k, replace=False))
        ell = suppliers[sups[0]]["lead"]
        lots = []
        total = int(round(rng.uniform(0, 10) * rate))
        if total > 0:
            lots.append({"qty": total, "exp": int(rng.integers(1, L + 1)) - 1})
        pid = f"P{i+1:03d}"
        products.append({"id": pid, "retail": retail, "R": int(round(rate * (ell + 7))),
                         "S": int(round(rate * min(ell + 30, L))), "lots": lots, "demand": demand,
                         "rate": round(rate, 6)})
        need += lst * max(0, sum(demand["base"]) - total)
        for s in sups:
            n = int(rng.choice([12, 24]))
            moq = int(rng.choice([0, n]))
            bps, prices = [0], [lst]
            if rng.random() < 0.5:
                bps.append(2 * n)
                prices.append(min(lst - 1, int(round(lst * (1 - rng.uniform(0.03, 0.15))))))
            bonus = None
            if rng.random() < 0.5:
                beta = 2 * n
                bonus = {"beta": beta, "phi": max(1, int(round(beta * 0.1))),
                         "life_free": L if rng.random() < 0.5 else L // 2}
            offers.append({"product": pid, "supplier": f"S{s+1}", "currency": "EGP",
                           "tiers": [{"b": b, "price": p} for b, p in zip(bps, prices)],
                           "moq": moq, "mult": n, "bonus": bonus, "life": L})
    need = max(need, 1000)
    tight = rng.random() < 0.5
    B = need // 2 if tight else need * 3
    K0 = B // 2 if tight else B
    r = Fraction(B - K0, T - 1)
    inst = {"id": f"T{seed}", "case": "T", "seed": seed, "binding": None, "T": T, "currency": "EGP",
            "products": products, "suppliers": suppliers, "offers": offers, "budget": int(B),
            "K0": int(K0), "r": f"{r.numerator}/{r.denominator}", "weights": WEIGHTS}
    return inst


def s_fixtures():
    """S1..S5 hand-checkable fixtures (v2 §11). Delay 0 for S (hand answers assume it)."""
    def base(lead=0, life=40, lfree=40, dem=(2, 2, 2)):
        T = 60
        return {"id": None, "case": "S", "seed": None, "binding": False, "T": T, "currency": "EGP",
                "products": [{"id": "P001", "retail": 1300, "R": 1000, "S": 1000,
                              "lots": [{"qty": 20, "exp": 29}],
                              "demand": {"low": [dem[0]] * T, "base": [dem[1]] * T, "high": [dem[2]] * T},
                              "rate": dem[1]}],
                "suppliers": [{"id": "S1", "V": 0, "term": 0, "lead": lead, "delay": 0}],
                "offers": [{"product": "P001", "supplier": "S1", "currency": "EGP",
                            "tiers": [{"b": 0, "price": 1000}, {"b": 120, "price": 900}],
                            "moq": 0, "mult": 1, "bonus": {"beta": 100, "phi": 10, "life_free": lfree},
                            "life": life}],
                "budget": 10 ** 9, "K0": 10 ** 9, "r": "0/1", "weights": WEIGHTS}
    fx = {"S1": base(), "S2": base(lead=7), "S3": base(lfree=20), "S4": base(dem=(1, 2, 3)),
          "S5": base(life=90)}
    for k, v in fx.items():
        v["id"] = k
    return fx


S_HAND = {"S1": {"x": 60, "cost": 60000, "EU": "40", "EW": "0"},
          "S2": {"x": 74, "cost": 74000, "EU": "26", "EW": "0"},
          "S3": {"x": 60, "cost": 60000, "EU": "40", "EW": "0"},
          "S4": {"x": 100, "cost": 100000, "EU": "40", "EW": "50"},
          "S5": {"x": 120, "cost": 93000, "EU": "0", "EW": "0"}}


if __name__ == "__main__":
    import os
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    for k, v in s_fixtures().items():
        json.dump(v, open(f"{out}/{k}.json", "w"))
    json.dump(S_HAND, open(f"{out}/S_hand_answers.json", "w"), indent=1, sort_keys=True)
    for seed in list(range(1001, 1031)):
        json.dump(generate("M", seed), open(f"{out}/M{seed}.json", "w"))
    for seed in list(range(2001, 2031)):
        json.dump(generate("C", seed), open(f"{out}/C{seed}.json", "w"))
    for seed in range(3001, 3400):
        t = generate_T(seed)
        json.dump(t, open(f"{out}/Tcand{seed}.json", "w"))
