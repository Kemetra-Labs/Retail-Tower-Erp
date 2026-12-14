"""Out-of-sample check: frozen plans re-scored under held-out demand series (3 seeds per instance)."""
import copy, json, sys, glob
from fractions import Fraction as F
from statistics import median
import numpy as np
from core import Model, evaluate
from analyze import load
d, methods = sys.argv[1], sys.argv[2].split(",")
R = load(d)
out = {m: [] for m in methods}
for inst in sorted(R):
    I = json.load(open(f"fx/{inst}.json"))
    for k in range(3):
        J = copy.deepcopy(I)
        rng = np.random.Generator(np.random.PCG64(10_000_000 + J["seed"] * 10 + k))
        for p in J["products"]:
            for name, lv in (("low", 0.7), ("base", 1.0), ("high", 1.3)):
                p["demand"][name] = [int(v) for v in rng.poisson(p["rate"] * lv, J["T"])]
        m = Model(J)
        vals = {}
        for meth in methods:
            r = R[inst].get(meth)
            if not r or r.get("status") != "PLAN":
                continue
            plan = {(l["product"], l["supplier"]): l["x"] for l in r["plan"]}
            e = evaluate(m, plan)
            loss = F(e["u20"], 20) + F(e["w20"], 20) + F(e["cost"])
            vals[meth] = loss
        if not vals:  # none of the requested methods has a plan for this instance
            continue
        best = min(vals.values())
        for meth, v in vals.items():
            out[meth].append(float((v - best) / best))
for meth, xs in out.items():
    if not xs:
        print(meth, "n=0 (no plans)")
        continue
    print(meth, "n=%d median excess loss vs best %.3f%%  p90 %.3f%%  wins %d" % (
        len(xs), 100 * median(xs), 100 * sorted(xs)[int(0.9 * len(xs))], sum(1 for x in xs if x == 0)))
