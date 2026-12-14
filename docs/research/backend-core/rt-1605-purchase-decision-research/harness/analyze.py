"""RT-1605 analysis: comparators, materiality criteria (v2 §9 + v4 §6.6), statistics."""
import glob, json, math, sys
from fractions import Fraction
from statistics import median

def load(d):
    R = {}
    for f in glob.glob(f"{d}/*.json"):
        r = json.load(open(f))
        R.setdefault(r["instance"], {})[r["method"]] = r
    return R


def lexof(r):
    e = r["eval"]
    return (e["u20"], e["w20"], Fraction(e["cost"]))


def valid(r):
    return r and r.get("status") == "PLAN" and not r["eval"]["violations"] and r["validator"]["status"] == "PASS"


def cpsu(r):
    c = r["eval"]["cpsu"]
    return Fraction(c) if c is not None else None


def comparator(rs, pool):
    cands = [rs[m] for m in pool if m in rs and valid(rs[m]) and cpsu(rs[m]) is not None]
    if not cands:
        return None
    return min(cands, key=lexof)


def binom_lcb_index(n, alpha=0.05):
    # largest k with P(Bin(n,1/2) <= k-1) <= alpha ; LCB = k-th smallest (1-based)
    acc, k = 0.0, 0
    for j in range(n + 1):
        p = math.comb(n, j) / 2 ** n
        if acc + p > alpha:
            break
        acc += p
        k = j + 1
    k = max(k, 1)  # too few cases for the target level: report the minimum and its true coverage
    return k, 1 - sum(math.comb(n, j) / 2 ** n for j in range(k))


def wilcoxon(d):
    d = [x for x in d if x != 0]
    n = len(d)
    if n == 0:
        return 1.0
    a = sorted((abs(x), i) for i, x in enumerate(d))
    ranks = [0.0] * n
    i = 0
    tie = 0
    while i < n:
        j = i
        while j + 1 < n and a[j + 1][0] == a[i][0]:
            j += 1
        r = (i + j) / 2 + 1
        for k in range(i, j + 1):
            ranks[a[k][1]] = r
        t = j - i + 1
        tie += t ** 3 - t
        i = j + 1
    Wp = sum(r for r, x in zip(ranks, d) if x > 0)
    mu = n * (n + 1) / 4
    sd = math.sqrt(n * (n + 1) * (2 * n + 1) / 24 - tie / 48)
    if sd == 0:
        return 1.0
    z = (Wp - mu) / sd
    return math.erfc(abs(z) / math.sqrt(2))


def case_stats(R, insts, cand, pool, tl=300):
    rel, rows = [], []
    c4 = True
    c5_fail = []
    within = 0
    defined = 0
    for i in insts:
        rs = R.get(i, {})
        comp = comparator(rs, pool)
        mr = rs.get(cand)
        if mr is None or mr.get("status") != "PLAN" or not valid(mr):
            c4 = False
            rows.append({"inst": i, "issue": "no valid plan"})
            continue
        lv = mr.get("info", {}).get("levels")
        if lv is None or not mr["info"].get("breach"):
            within += 1
        if comp is None:
            rows.append({"inst": i, "issue": "no comparator"})
            continue
        defined += 1
        cm, cc = cpsu(mr), cpsu(comp)
        if cm is None:
            c4 = False
            continue
        r = float((cc - cm) / cc)
        rel.append(r)
        eu = mr["eval"]["u20"] <= comp["eval"]["u20"]
        ew = mr["eval"]["w20"] <= comp["eval"]["w20"]
        sod = float(Fraction(mr["eval"]["stockout_days"]) - Fraction(comp["eval"]["stockout_days"])) <= 0.5
        if not (eu and ew and sod):
            c5_fail.append(i)
        tag = "tie" if (mr["eval"]["u20"], mr["eval"]["w20"]) == (comp["eval"]["u20"], comp["eval"]["w20"]) else (
            "avail_dominant" if mr["eval"]["u20"] < comp["eval"]["u20"] else "other")
        rows.append({"inst": i, "comp": comp["method"], "rel": round(r, 5), "tag": tag,
                     "lex_vs_comp": "better" if lexof(mr) < lexof(comp) else ("equal" if lexof(mr) == lexof(comp) else "worse")})
    n = len(rel)
    srt = sorted(rel)
    k, cov = binom_lcb_index(n) if n else (0, 0)
    med = median(rel) if rel else None
    ties = [r["rel"] for r in rows if r.get("tag") == "tie"]
    out = {"n_defined": defined, "median": med, "lcb": (srt[k - 1] if n else None), "lcb_k": k,
           "lcb_cov": round(cov, 4), "min": (srt[0] if n else None), "max": (srt[-1] if n else None),
           "p_wilcoxon": wilcoxon(rel) if rel else None, "median_tie": (median(ties) if ties else None),
           "n_tie": len(ties), "n_avail_dom": sum(1 for r in rows if r.get("tag") == "avail_dominant"),
           "lex_better": sum(1 for r in rows if r.get("lex_vs_comp") == "better"),
           "lex_equal": sum(1 for r in rows if r.get("lex_vs_comp") == "equal"),
           "lex_worse": sum(1 for r in rows if r.get("lex_vs_comp") == "worse"),
           "c1": defined >= 20, "c2": (med is not None and med >= 0.05), "c3": (n and srt[k - 1] > 0),
           "c4": c4, "c5": not c5_fail, "c5_fail": c5_fail, "c6_within_limits": within, "rows": rows}
    return out


def method_table(R, insts, methods):
    tab = {}
    for m in methods:
        rs = [R.get(i, {}).get(m) for i in insts]
        rs = [r for r in rs if r]
        plans = [r for r in rs if r.get("status") == "PLAN"]
        tab[m] = {
            "n": len(rs), "plans": len(plans),
            "hard_violations": sum(1 for r in plans if r["eval"]["violations"]),
            "validator_pass": sum(1 for r in plans if r["validator"]["status"] == "PASS"),
            "validator_disagree": sum(1 for r in plans if not r["validator"]["agrees"]),
            "crash": sum(1 for r in rs if r.get("status") == "CRASH"),
            "wall_med": median([r.get("proc_wall_s", 0) for r in rs]) if rs else None,
            "wall_max": max([r.get("proc_wall_s", 0) for r in rs]) if rs else None,
            "rss_max": max([r.get("peak_rss_mb", 0) for r in rs]) if rs else None,
            "breach": sum(1 for r in plans if r.get("info", {}).get("breach")),
        }
    return tab


def lex_rank(R, insts, methods):
    """How often each method attains the best lex value among methods (valid plans only)."""
    wins = {m: 0 for m in methods}
    for i in insts:
        rs = R.get(i, {})
        vals = {m: lexof(rs[m]) for m in methods if m in rs and valid(rs[m])}
        if not vals:
            continue
        best = min(vals.values())
        for m, v in vals.items():
            # level-3 tolerance 0.1% (MILP level-3 gap 1e-3)
            if v[:2] == best[:2] and v[2] <= best[2] + abs(best[2]) * Fraction(1, 1000) + 1:
                wins[m] += 1
    return wins


if __name__ == "__main__":
    d = sys.argv[1]
    R = load(d)
    insts = sorted(R)
    methods = sorted({m for i in R for m in R[i]})
    out = {"methods": method_table(R, insts, methods), "best_lex_count": lex_rank(R, insts, methods)}
    pools = {"v2_pool(B1,B2,B3)": ["B1", "B2", "B3"], "v4_pool(B1,H1,B2p,B3)": ["B1", "H1", "B2p", "B3"],
             "HS": ["HS"]}
    halves = {"all": insts, "binding": [i for i in insts if R[i][next(iter(R[i]))].get("binding")],
              "loose": [i for i in insts if not R[i][next(iter(R[i]))].get("binding")]}
    for cand in [m for m in ("M1", "M1p", "HS", "B2p") if m in methods]:
        for pn, pool in pools.items():
            if cand in pool:
                continue
            for hn, hi in halves.items():
                s = case_stats(R, hi, cand, pool)
                key = f"{cand} vs {pn} [{hn}]"
                out[key] = {k: v for k, v in s.items() if k != "rows"} if hn != "all" else s
    json.dump(out, open(f"{d}_analysis.json", "w"), indent=1, default=str)
    for k, v in out.items():
        if k in ("methods",):
            for m, t in v.items():
                print(m, t)
        elif k == "best_lex_count":
            print("best-lex", v)
        else:
            print(k, {kk: (round(vv, 4) if isinstance(vv, float) else vv) for kk, vv in v.items() if kk not in ("rows", "c5_fail")})
