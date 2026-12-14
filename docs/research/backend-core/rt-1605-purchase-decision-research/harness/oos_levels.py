"""Out-of-sample per level: lost-sales value, waste value, net cost and their sum, re-scored under held-out demand."""
import copy, json, sys
from fractions import Fraction as F
from statistics import median
import numpy as np
from core import Model, evaluate
from analyze import load
d, methods = sys.argv[1], sys.argv[2].split(",")
R = load(d)
acc = {m: {"lost": [], "waste": [], "cost": [], "total": [], "sod": []} for m in methods}
for inst in sorted(R):
    if any((R[inst].get(meth) or {}).get("status") != "PLAN" for meth in methods):
        continue  # compare only instances where every requested method has a plan (paired)
    I = json.load(open(f"fx/{inst}.json"))
    for k in range(3):
        J = copy.deepcopy(I)
        rng = np.random.Generator(np.random.PCG64(10_000_000 + J["seed"] * 10 + k))
        for p in J["products"]:
            for name, lv in (("low", 0.7), ("base", 1.0), ("high", 1.3)):
                p["demand"][name] = [int(v) for v in rng.poisson(p["rate"] * lv, J["T"])]
        m = Model(J)
        for meth in methods:
            r = R[inst].get(meth)
            plan = {(l["product"], l["supplier"]): l["x"] for l in r["plan"]}
            e = evaluate(m, plan)
            a = acc[meth]
            a["lost"].append(F(e["u20"], 20)); a["waste"].append(F(e["w20"], 20)); a["cost"].append(F(e["cost"]))
            a["total"].append(a["lost"][-1] + a["waste"][-1] + a["cost"][-1])
            a["sod"].append(F(e["stockout_days"]))
ref = methods[0]
for meth in methods:
    out = []
    for lvl in ("lost", "waste", "cost", "total"):
        xs, ys = acc[meth][lvl], acc[ref][lvl]
        out.append("%s sum %+.2f%% vs %s" % (lvl, 100 * float((sum(xs) - sum(ys)) / abs(sum(ys))), ref))
    sod = acc[meth]["sod"]
    out.append("mean stockout days per product %.3f" % float(sum(sod) / len(sod)) if sod else "no plans")
    print(meth, "; ".join(out))
