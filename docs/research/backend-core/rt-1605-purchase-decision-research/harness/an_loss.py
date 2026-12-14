"""In-sample total economic loss vs the M1pL plan, runtime and memory, per method (loss-objective report)."""
import json, glob, sys
from fractions import Fraction as F
from statistics import median
d, methods, ref = sys.argv[1], sys.argv[2].split(","), sys.argv[3]
rows, bad = {}, 0
for f in glob.glob(f"{d}/*__*.json"):
    r = json.load(open(f))
    if r.get("method") not in methods or r.get("status") != "PLAN":
        continue
    if r["eval"]["violations"] or r["validator"]["status"] != "PASS":
        bad += 1
    e = r["eval"]
    rows.setdefault(r["instance"], {})[r["method"]] = (F(e["u20"], 20) + F(e["w20"], 20) + F(e["cost"]), r["wall_s"],
                                                       r.get("peak_rss_mb"), r.get("info") or {})
print("plans failing evaluator or validator:", bad)
for m in methods:
    ins = [i for i in rows if m in rows[i] and ref in rows[i]]
    ex = [float((rows[i][m][0] - rows[i][ref][0]) / abs(rows[i][ref][0])) for i in ins]
    w = [rows[i][m][1] for i in ins]; rs = [rows[i][m][2] for i in ins]
    print(f"{m:5s} n={len(ex)} loss vs {ref} median {100*median(ex):+.3f}% max {100*max(ex):+.3f}% at-or-below {sum(1 for x in ex if x <= 0)}"
          f"  wall median {median(w):.1f}s max {max(w):.1f}s  peak RSS max {max(rs)} MB")
if ref.startswith("M1p"):
    st = [rows[i][ref][3] for i in rows if ref in rows[i]]
    print(ref, "breach (not proven):", sum(1 for s in st if s.get("breach")), "of", len(st),
          "| level status:", sorted(set(s["levels"][0]["status"] for s in st if s.get("levels"))),
          "| max gap", max((s["levels"][0]["gap"] for s in st if s.get("levels")), default=None))
