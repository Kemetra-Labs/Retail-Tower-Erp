"""RT-1605 shadow validation on a realistic SYNTHETIC store (research-local, no real data).

A synthetic "true world" (categories with typical margins, shelf lives, salvage, weekday pattern,
trend, unannounced promotions, over-dispersed and intermittent demand, late deliveries) runs for
182 days of history and then 12 weekly reviews. At each review every method sees only the past:
a simple forecaster turns history into a 14-day planning instance (low/base/high scenarios), the
method plans one order, the plan is checked by the evaluator and the independent validator, and
the week is then played out against the TRUE demand by this file's own day-by-day simulator
(FEFO selling, expiry, salvage, late deliveries, holding cost). The simulator does not use the
engine's model code. All methods face the same demand and the same late deliveries.

usage: shadow.py run OUT SEED REGIME METHODS     (REGIME: loose | tight)
       shadow.py report OUT
"""
import json, math, os, sys, time
from fractions import Fraction
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

HIST, WEEKS, REVIEW, T = 182, 12, 7, 14
HOLD_RATE = 0.25 / 365          # cost of capital and storage, per day, on inventory at cost
LATE_P, LATE_DAYS = 0.2, 3      # matches the planning weights (late 1/5, delay 3)
DOW = [0.95, 0.90, 0.90, 0.95, 1.10, 1.30, 0.90]
FILL_TARGET = {"A": 0.97, "B": 0.95, "C": 0.90}
# category: share, shelf life (days), margin on retail, base daily rate, NegBin k, zero-inflation,
#           salvage (fraction of cost recovered on expiry), supplier group
CATS = {
    "dairy":    (0.20, (10, 21), (0.10, 0.18), (4.0, 30.0), 12.0, 0.00, 0.0, "fresh"),
    "dry":      (0.40, (180, 540), (0.08, 0.15), (1.0, 20.0), 5.0, 0.00, 0.3, "dry"),
    "personal": (0.25, (365, 730), (0.25, 0.40), (0.2, 4.0), 2.0, 0.20, 0.3, "dry"),
    "otc":      (0.15, (365, 1095), (0.15, 0.25), (0.1, 3.0), 1.5, 0.30, 0.5, "dry"),
}
WEIGHTS = {"demand": {"low": "1/4", "base": "1/2", "high": "1/4"},
           "lead": {"nominal": "4/5", "late": "1/5"}}


def _loguni(rng, lo, hi):
    return float(math.exp(rng.uniform(math.log(lo), math.log(hi))))


def world(seed, n_products=40):
    """The synthetic store: catalogue, suppliers, offers and the TRUE daily demand path."""
    rng = np.random.Generator(np.random.PCG64(seed))
    days = HIST + WEEKS * REVIEW + T
    sups = [{"id": "S1", "group": "fresh", "lead": 1, "term": 0, "V": 0},
            {"id": "S2", "group": "fresh", "lead": 2, "term": 7, "V": 50000},
            {"id": "S3", "group": "dry", "lead": 3, "term": 15, "V": 200000},
            {"id": "S4", "group": "dry", "lead": 5, "term": 30, "V": 500000}]
    names = list(CATS)
    shares = np.array([CATS[c][0] for c in names])
    prods, offers, demand = [], [], {}
    for i in range(n_products):
        cat = names[int(rng.choice(len(names), p=shares / shares.sum()))]
        _, life, marg, rate_r, k, zi, salv, grp = CATS[cat]
        pid = f"P{i+1:03d}"
        L = int(rng.integers(life[0], life[1] + 1))
        cost = int(round(_loguni(rng, 5, 200) * 100))            # piastres
        margin = float(rng.uniform(*marg))
        retail = int(round(cost / (1 - margin)))
        rate = _loguni(rng, *rate_r)
        trend = float(rng.uniform(-0.2, 0.2)) / 365               # per day
        mu = np.array([rate * DOW[t % 7] * (1 + trend * (t - HIST)) for t in range(days)])
        # unannounced promotions: 1-2 weeks at x1.6-2.5, half of them inside the test period
        for _ in range(int(rng.integers(1, 3))):
            s = int(rng.integers(HIST - 60, HIST + WEEKS * REVIEW - 7))
            mu[s:s + 7] *= float(rng.uniform(1.6, 2.5))
        mu = np.maximum(mu, 0.0)
        lam = rng.gamma(k, mu / k)                                 # NegBin = Poisson-Gamma
        d = rng.poisson(lam)
        if zi > 0:
            d = np.where(rng.random(days) < zi, 0, d)
        demand[pid] = [int(v) for v in d]
        prods.append({"id": pid, "cat": cat, "life": L, "cost": cost, "retail": retail,
                      "salvage": salv, "rate": rate})
        group = [s for s in sups if s["group"] == grp]
        for s in group[:int(rng.integers(1, len(group) + 1))]:
            n = int(rng.choice([1, 6, 12])) if cat != "dairy" else int(rng.choice([1, 6]))
            moq = int(rng.integers(0, 3)) * n
            K = int(rng.integers(0, 3))
            bps, prices = [0], [cost]
            for b, dd in list(zip((4, 10), (rng.uniform(0.02, 0.05), rng.uniform(0.06, 0.10))))[:K]:
                bps.append(n * b)
                prices.append(min(prices[-1] - 1, int(round(cost * (1 - dd)))))
            bonus = None
            if cat != "dairy" and rng.random() < 0.25:
                beta = n * int(rng.choice([5, 10]))
                bonus = {"beta": beta, "phi": max(1, int(round(beta * 0.05))),
                         "life_free": L if rng.random() < 0.5 else max(1, L // 2)}
            offers.append({"product": pid, "supplier": s["id"], "currency": "EGP",
                           "tiers": [{"b": b, "price": p} for b, p in zip(bps, prices)],
                           "moq": moq, "mult": n, "bonus": bonus, "life": L})
    # starting stock: 5-15 days of demand, one lot with part of its life left
    stock = {}
    for p in prods:
        q = int(round(p["rate"] * rng.uniform(5, 15)))
        stock[p["id"]] = [[q, HIST - 1 + int(rng.integers(max(2, p["life"] // 3), p["life"] + 1)), p["cost"]]] if q else []
    # late deliveries, drawn once per (review, supplier): the same for every method
    late = rng.random((WEEKS, len(sups))) < LATE_P
    return {"seed": seed, "products": prods, "suppliers": sups, "offers": offers,
            "demand": demand, "stock": stock, "late": late.tolist()}


def _spread(total_per_day, n):
    """Integer daily vector with cumulative rounding (sums stay close to the real totals)."""
    out, acc, prev = [], 0.0, 0
    for v in total_per_day[:n]:
        acc += v
        cur = int(round(acc))
        out.append(max(0, cur - prev))
        prev = cur
    return out


def forecast(hist, tau, T=T):
    """Seasonal-naive with level: weekday profile from up to 26 weeks, level from the last 4 weeks
    (deseasonalised), spread from the variation of the last 12 weekly totals."""
    h = np.array(hist[max(0, tau - 182):tau], dtype=float)
    off = tau - len(h)
    prof = np.ones(7)
    if h.sum() > 0:
        by = np.array([h[[j for j in range(len(h)) if (j + off) % 7 == d]].mean() for d in range(7)])
        if by.mean() > 0:
            prof = 0.5 * by / by.mean() + 0.5                       # shrink toward flat
    last = np.array([h[j] / prof[(j + off) % 7] for j in range(len(h) - 28, len(h))])
    level = float(last.mean())
    wk = [h[len(h) - 7 * (w + 1):len(h) - 7 * w].sum() for w in range(12)]
    cv = float(np.std(wk) / np.mean(wk)) if np.mean(wk) > 0 else 1.0
    cv = min(max(cv, 0.1), 0.9)
    base = [level * prof[(tau + t) % 7] for t in range(T)]
    return level, {"low": _spread([b * (1 - cv) for b in base], T), "base": _spread(base, T),
                   "high": _spread([b * (1 + cv) for b in base], T)}


def instance(W, tau, lots, transit, regime, T=T):
    """The planning instance (14 days unless T is given) a method sees at review day tau."""
    prods, need = [], 0
    for p in W["products"]:
        level, dem = forecast(W["demand"][p["id"]], tau, T)
        il = [{"qty": q, "exp": e - tau} for q, e, _ in lots[p["id"]] if q > 0 and e >= tau]
        # in-transit units are shown as stock that is already there (inventory position)
        il += [{"qty": q, "exp": e - tau} for a, q, e, _ in transit[p["id"]] if q > 0]
        prods.append({"id": p["id"], "retail": p["retail"], "lots": il, "demand": dem,
                      "rate": round(level, 6), "R": int(round(level * 7)), "S": int(round(level * 21))})
        need += p["cost"] * sum(dem["base"][:REVIEW])
    budget = max(10000, int(need * (1.5 if regime == "loose" else 1.0)))
    sups = [{"id": s["id"], "V": s["V"], "term": s["term"], "lead": s["lead"], "delay": LATE_DAYS}
            for s in W["suppliers"]]
    return {"id": f"SH{W['seed']}_{tau}", "case": "SH", "seed": W["seed"], "binding": regime == "tight",
            "T": T, "currency": "EGP", "products": prods, "suppliers": sups, "offers": W["offers"],
            "budget": budget, "K0": budget, "r": "0/1", "weights": WEIGHTS}


def plan_for(method, I):
    """method[@g]: with @g the method plans with lost sales valued at g x retail (a service knob;
    the shadow simulator still books the real retail price)."""
    import copy
    import core, methods as M
    method = method.split("#")[0]
    if "@" in method:
        method, g = method.split("@")
        I = copy.deepcopy(I)
        for p in I["products"]:
            p["retail"] = int(round(p["retail"] * float(g)))
    m = core.Model(I)
    if method == "H1":
        return M.h1(m)[0], {}
    if method == "B3L":
        with M.objective("loss"):
            return M.b3(core.Model(I))[0], {}
    if method == "ENGFL":
        import engine
        r = engine.decide(I, exact_stage=True, portfolio=False, mip_time=30.0, objective="loss")
        if r["status"] != "PLAN":
            return {}, {"status": r["status"]}
        return {(l["product"], l["supplier"]): l["x"] for l in r["plan"]}, {"source": r["source"]}
    raise ValueError(method)


def run(W, method, regime):
    import core, validator
    prod = {p["id"]: p for p in W["products"]}
    sidx = {s["id"]: i for i, s in enumerate(W["suppliers"])}
    off = {(o["product"], o["supplier"]): o for o in W["offers"]}
    lots = {pid: [list(l) for l in W["stock"][pid]] for pid in prod}      # [qty, exp, unit cost]
    transit = {pid: [] for pid in prod}                                   # [arrival, qty, exp, unit cost]
    start_inv = sum(q * c for pid in prod for q, e, c in lots[pid])
    acc = {k: 0.0 for k in ("revenue", "cogs", "purchases", "salvage", "waste_cost", "holding",
                            "lost_units", "lost_revenue", "lost_margin", "demand_units", "sold_units",
                            "waste_units", "stockout_days")}
    per = {pid: {"dem": 0, "sold": 0, "rev": 0} for pid in prod}
    viol = refused = 0
    wall = []
    for w in range(WEEKS):
        tau = HIST + w * REVIEW
        # method[@g][#H]: H is the planning horizon in days (default 14)
        I = instance(W, tau, lots, transit, regime, int(method.split("#")[1]) if "#" in method else T)
        t0 = time.time()
        plan, info = plan_for(method, I)
        wall.append(time.time() - t0)
        if info.get("status"):
            refused += 1
        m = core.Model(I)
        ev = core.evaluate(m, plan)
        vr = validator.validate(I, core.plan_to_json(plan), ev)
        if ev["violations"] or vr["status"] != "PASS":
            viol += 1
        for (pid, sid), x in plan.items():
            if x <= 0:
                continue
            o = off[(pid, sid)]
            s = W["suppliers"][sidx[sid]]
            a = tau + s["lead"] + (LATE_DAYS if W["late"][w][sidx[sid]] else 0)
            outlay = m.price(pid, sid, x)
            acc["purchases"] += outlay
            transit[pid].append([a, x, a + o["life"] - 1, outlay / x])
            g = m.free(pid, sid, x)
            if g:
                transit[pid].append([a, g, a + o["bonus"]["life_free"] - 1, 0.0])
        for t in range(tau, tau + REVIEW):
            for pid, p in prod.items():
                arr = [x for x in transit[pid] if x[0] <= t]
                transit[pid] = [x for x in transit[pid] if x[0] > t]
                lots[pid] += [[q, e, c] for a, q, e, c in arr]
                D = W["demand"][pid][t]
                per[pid]["dem"] += D
                acc["demand_units"] += D
                for l in sorted(lots[pid], key=lambda l: l[1]):     # FEFO
                    if D == 0:
                        break
                    if l[1] >= t and l[0] > 0:
                        s_ = min(l[0], D)
                        l[0] -= s_
                        D -= s_
                        acc["sold_units"] += s_
                        acc["revenue"] += s_ * p["retail"]
                        acc["cogs"] += s_ * l[2]
                        per[pid]["sold"] += s_
                        per[pid]["rev"] += s_ * p["retail"]
                if D > 0:
                    acc["lost_units"] += D
                    acc["lost_revenue"] += D * p["retail"]
                    acc["lost_margin"] += D * (p["retail"] - p["cost"])
                    acc["stockout_days"] += 1
                keep = []
                for l in lots[pid]:
                    if l[0] > 0 and l[1] <= t:                     # expires at the end of day t
                        acc["waste_units"] += l[0]
                        acc["waste_cost"] += l[0] * l[2] * (1 - p["salvage"])
                        acc["salvage"] += l[0] * l[2] * p["salvage"]
                    elif l[0] > 0:
                        keep.append(l)
                lots[pid] = keep
                acc["holding"] += HOLD_RATE * sum(q * c for q, e, c in lots[pid])
    end_inv = sum(q * c for pid in prod for q, e, c in lots[pid]) + \
        sum(q * c for pid in prod for a, q, e, c in transit[pid])
    # ABC by true revenue potential over the test period
    pot = sorted(prod, key=lambda pid: -per[pid]["dem"] * prod[pid]["retail"])
    cls = {pid: ("A" if i < 0.2 * len(pot) else "B" if i < 0.5 * len(pot) else "C") for i, pid in enumerate(pot)}
    fill = {}
    for c in "ABC":
        ids = [pid for pid in prod if cls[pid] == c]
        d = sum(per[pid]["dem"] for pid in ids)
        s_ = sum(per[pid]["sold"] for pid in ids)
        fill[c] = s_ / d if d else 1.0
        fill[c + "_products_below_target"] = sum(1 for pid in ids if per[pid]["dem"] and
                                                 per[pid]["sold"] / per[pid]["dem"] < FILL_TARGET[c])
    cat = {}
    for pid in prod:
        c = cat.setdefault(prod[pid]["cat"], [0, 0])
        c[0] += per[pid]["dem"]
        c[1] += per[pid]["sold"]
    fill_cat = {c: v[1] / v[0] for c, v in cat.items() if v[0]}
    profit = acc["revenue"] + acc["salvage"] - acc["purchases"] - acc["holding"] + end_inv - start_inv
    return {"seed": W["seed"], "regime": regime, "method": method, "weeks": WEEKS,
            "profit": profit, "end_inv": end_inv, "start_inv": start_inv, **acc,
            "fill_rate": acc["sold_units"] / max(1, acc["demand_units"]), "fill": fill,
            "fill_cat": fill_cat, "demand_cat": {c: v[0] for c, v in cat.items()},
            "plans_with_violation": viol, "refused": refused, "wall_median_s": float(np.median(wall)),
            "wall_max_s": float(max(wall))}


def report(out):
    rows = [json.load(open(os.path.join(out, f))) for f in sorted(os.listdir(out)) if f.endswith(".json")]
    order = ["H1", "B3L", "ENGFL", "B3L@1.5", "ENGFL@1.5", "B3L@2", "ENGFL@2", "ENGFL@3",
             "H1#28", "B3L#28", "ENGFL#21", "ENGFL#28", "ENGFL#42", "ENGFL@2#28"]
    meths = sorted({r["method"] for r in rows}, key=lambda m: order.index(m) if m in order else 99)
    print("SYNTHETIC DATA ONLY. Shadow validation: 12 weekly reviews after 182 days of history; money in EGP.")
    for regime in ("loose", "tight"):
        rs = [r for r in rows if r["regime"] == regime]
        if not rs:
            continue
        seeds = sorted({r["seed"] for r in rs})
        print(f"\n== budget {regime}: {len(seeds)} stores")
        by = {(r["seed"], r["method"]): r for r in rs}
        for mth in meths:
            got = [by[(s, mth)] for s in seeds if (s, mth) in by]
            if not got:
                continue
            f = lambda k: sum(r[k] for r in got)
            ref = [by[(s, "H1")] for s in seeds if (s, "H1") in by and (s, mth) in by]
            dp = [(by[(s, mth)]["profit"] - by[(s, "H1")]["profit"]) / abs(by[(s, "H1")]["profit"])
                  for s in seeds if (s, "H1") in by and (s, mth) in by]
            # per category: sold / demand summed over the stores
            fc = {c: sum(r["fill_cat"].get(c, 0) * r["demand_cat"].get(c, 0) for r in got) /
                  max(1, sum(r["demand_cat"].get(c, 0) for r in got)) for c in CATS}
            print(f"{mth:10s} stores {len(got):2d}  profit {f('profit')/100:12,.0f}  vs H1 median {100*np.median(dp):+6.2f}% "
                  f"(better in {sum(1 for x in dp if x > 0)}/{len(dp)} paired)  revenue {f('revenue')/100:12,.0f}  "
                  f"net waste (cost - salvage) {f('waste_cost')/100:9,.0f}  lost margin {f('lost_margin')/100:10,.0f}  "
                  f"holding {f('holding')/100:7,.0f}  fill {f('sold_units')/f('demand_units'):.3f}  "
                  f"fill A/B/C {np.mean([r['fill']['A'] for r in got]):.3f}/{np.mean([r['fill']['B'] for r in got]):.3f}/"
                  f"{np.mean([r['fill']['C'] for r in got]):.3f}  products below fill target "
                  f"{sum(r['fill']['A_products_below_target'] + r['fill']['B_products_below_target'] + r['fill']['C_products_below_target'] for r in got)}"
                  f"  plans with a violation {f('plans_with_violation'):.0f}  refused {f('refused'):.0f}"
                  f"  fill by category " + "/".join(f"{c} {fc[c]:.3f}" for c in CATS) +
                  f"  plan time median {np.median([r['wall_median_s'] for r in got]):.1f}s max {max(r['wall_max_s'] for r in got):.1f}s")


if __name__ == "__main__":
    if sys.argv[1] == "run":
        out, seed, regime = sys.argv[2], int(sys.argv[3]), sys.argv[4]
        os.makedirs(out, exist_ok=True)
        W = world(seed)
        for mth in sys.argv[5].split(","):
            r = run(W, mth, regime)
            json.dump(r, open(os.path.join(out, f"{seed}_{regime}_{mth}.json"), "w"))
            print(mth, regime, seed, round(r["profit"] / 100), flush=True)
    elif sys.argv[1] == "report":
        report(sys.argv[2])
