"""RT-1605 benchmark runner. One process per (instance, method); peak RSS from wait4.
usage: bench.py run FX OUT METHODS INSTANCES [--jobs 3] [--tl 300]
       bench.py one FX OUT METHOD INSTANCE TL    (internal)
"""
import json, os, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable


def one(fx, out, method, inst, tl):
    sys.path.insert(0, HERE)
    from core import Model, Refused, evaluate, plan_to_json
    from methods import METHODS
    import milp, validator
    I = json.load(open(f"{fx}/{inst}.json"))
    res = {"instance": inst, "method": method, "case": I.get("case"), "binding": I.get("binding")}
    t0 = time.time()
    try:
        m = Model(I)
    except Refused as e:
        res.update(status="REFUSED", reason=e.code)
        json.dump(res, open(f"{out}/{inst}__{method}.json", "w"))
        return
    info = {}
    if method in ("ENG", "ENGX"):
        import engine
        r = engine.decide(I, exact_stage=(method == "ENGX"), mip_time=tl)
        if r["status"] != "PLAN":
            res.update(status=r["status"], info=r.get("info"), wall_s=round(time.time() - t0, 2))
            json.dump(res, open(f"{out}/{inst}__{method}.json", "w"), default=str)
            return
        plan = {(l["product"], l["supplier"]): l["x"] for l in r["plan"]}
        info = {"source": r["source"], "certificate": r["certificate"], **{k: v for k, v in r["info"].items()}}
    elif method in ("M1", "M1p", "M1pc"):
        warm = None
        if method == "M1p":
            hp = f"{out}/{inst}__HS.json"
            hj = json.load(open(hp)) if os.path.exists(hp) else {}
            if hj.get("status") == "PLAN":
                warm = {(l["product"], l["supplier"]): l["x"] for l in hj["plan"]}
            else:
                warm, _ = METHODS["HS"](m)
        plan, info = milp.solve(m, daily=(method == "M1"), warm_plan=warm, time_limit=tl)
        if plan is None:
            res.update(status="NO_PLAN", info=info, wall_s=round(time.time() - t0, 2))
            json.dump(res, open(f"{out}/{inst}__{method}.json", "w"))
            return
    else:
        plan, info = METHODS[method](m)
    wall = time.time() - t0
    ev = evaluate(m, plan)
    v = validator.validate(I, plan_to_json(plan), ev)
    per = ev.pop("per_product")
    res.update(status="PLAN", wall_s=round(wall, 2), plan=plan_to_json(plan), eval=ev, info=info,
               validator={"status": v["status"], "findings": v["findings"],
                          "agrees": not any(f.startswith(("V11", "V12", "violation-claim")) for f in v["findings"])})
    json.dump(res, open(f"{out}/{inst}__{method}.json", "w"), default=str)


def launch(fx, out, method, inst, tl):
    t0 = time.time()
    f = f"{out}/{inst}__{method}.json"
    if os.path.exists(f):
        os.remove(f)
    p = subprocess.Popen([PY, os.path.join(HERE, "bench.py"), "one", fx, out, method, inst, str(tl)],
                         stdout=subprocess.DEVNULL, stderr=open(f"{out}/{inst}__{method}.err", "w"))
    _, status, ru = os.wait4(p.pid, 0)
    wall = time.time() - t0
    f = f"{out}/{inst}__{method}.json"
    if os.path.exists(f):
        r = json.load(open(f))
    else:
        r = {"instance": inst, "method": method, "status": "CRASH"}
    r["proc_wall_s"] = round(wall, 2)
    r["peak_rss_mb"] = round(ru.ru_maxrss / 1024, 1)
    r["exit"] = status
    json.dump(r, open(f, "w"), default=str)
    print(f"{time.strftime('%H:%M:%S')} {inst} {method} {r['status']} {wall:.1f}s {r['peak_rss_mb']}MB", flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "one":
        one(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], float(sys.argv[6]))
        sys.exit(0)
    fx, out, methods, insts = sys.argv[2], sys.argv[3], sys.argv[4].split(","), sys.argv[5].split(",")
    jobs = int(sys.argv[sys.argv.index("--jobs") + 1]) if "--jobs" in sys.argv else 3
    tl = float(sys.argv[sys.argv.index("--tl") + 1]) if "--tl" in sys.argv else 300.0
    os.makedirs(out, exist_ok=True)
    heur = [m for m in methods if not (m.startswith("M1") or m == "ENGX")]
    mip = [m for m in methods if m.startswith("M1") or m == "ENGX"]
    with ThreadPoolExecutor(jobs) as ex:
        list(ex.map(lambda a: launch(fx, out, a[0], a[1], tl), [(m, i) for i in insts for m in heur]))
    with ThreadPoolExecutor(jobs) as ex:
        list(ex.map(lambda a: launch(fx, out, a[0], a[1], tl), [(m, i) for i in insts for m in mip]))
