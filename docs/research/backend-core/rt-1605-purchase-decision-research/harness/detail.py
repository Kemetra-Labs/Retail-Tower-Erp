import sys, json
from statistics import median
from fractions import Fraction as F
from analyze import load, valid
R = load(sys.argv[1]); A, Bm = sys.argv[2], sys.argv[3]
rows = []
for i in sorted(R):
    a, b = R[i].get(A), R[i].get(Bm)
    if not (valid(a) and valid(b)): continue
    ea, eb = a["eval"], b["eval"]
    du = (eb["u20"] - ea["u20"]) / max(eb["u20"], 1)
    dw = ea["w20"] - eb["w20"]
    dout = (ea["outlay"] - eb["outlay"]) / max(eb["outlay"], 1)
    # net economic: lost-sales value + waste value + net cost (all EGP-piastres expectation)
    na = F(ea["u20"], 20) + F(ea["w20"], 20) + F(ea["cost"]); nb = F(eb["u20"], 20) + F(eb["w20"], 20) + F(eb["cost"])
    sod = float(F(ea["stockout_days"]) - F(eb["stockout_days"]))
    rows.append((i, du, dw, dout, float((nb - na) / nb), sod))
print(f"{A} vs {Bm}: n={len(rows)}")
print(" median lost-sales value reduction %.2f%%, max %.2f%%" % (100 * median(r[1] for r in rows), 100 * max(r[1] for r in rows)))
print(" waste value higher on %d, lower on %d" % (sum(r[2] > 0 for r in rows), sum(r[2] < 0 for r in rows)))
print(" outlay change median %.2f%%" % (100 * median(r[3] for r in rows)))
print(" total economic loss (lost value + waste value + net cost) reduction median %.2f%%, min %.2f%%, max %.2f%%" % (100 * median(r[4] for r in rows), 100 * min(r[4] for r in rows), 100 * max(r[4] for r in rows)))
print(" stockout days worse >0.5 on %d; median delta %.3f" % (sum(r[5] > 0.5 for r in rows), median(r[5] for r in rows)))
