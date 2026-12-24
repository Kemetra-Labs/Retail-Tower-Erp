"""Find the product runs whose coverage sonar.yml has not scanned yet (RTV-16).

sonar.yml used to start on every push and hold a runner for up to 55 minutes while the product
workflows finished. It now runs on a schedule, and this script looks once and exits: it never waits.

For each product: the newest completed push run on main that has coverage.
 - Coverage job skipped (affected-only main CI, RT-1471 Phase 3, or a failed upstream job): no coverage,
   passed over, so the product's last real coverage is used.
 - Coverage job green: returned without looking for the artifact, so a missing one fails that product's scan.
 - Anything else (red, cancelled, absent): returned only if the run did upload the artifact. The red run on
   main is the signal for that commit; it must not hide older coverage.
 - Only runs that completed before this sonar run was created count; the next run takes the later ones.
 - The run is returned only if it completed after the last sonar run that looked was created (--all returns
   it anyway). The two rules together put each completed run in the window of exactly one look.
   The newest run is chosen before that check, so an older run that finishes late never replaces a newer
   analysis.

Any API error exits non-zero. A sonar run that failed here did not look, so the next one covers its window.
"""

import argparse
import json
import subprocess
import sys
from datetime import datetime, timedelta

# product -> (workflow file, the job that uploads its sonar-coverage-* artifact)
PRODUCTS = {
    "pos": ("pos.yml", "pos/test"),
    "admin-console": ("admin-console.yml", "admin/build-test"),
    "backend-core": ("backend-core.yml", "bc/db-integration"),
    "erpnext-connector": ("erpnext-connector.yml", "connector/unit-tests-and-lint"),
}
FIND_JOB = "sonar/find"
# The sonar-coverage-* artifacts are kept for 3 days; an older run has nothing to scan.
ARTIFACT_DAYS = 3


def gh_api(path):
    out = subprocess.run(["gh", "api", path], check=True, stdout=subprocess.PIPE, text=True).stdout
    return json.loads(out)


def paged(api, path, key):
    page = 1
    while True:
        rows = api(f"{path}&per_page=100&page={page}")[key]
        yield from rows
        if len(rows) < 100:
            return
        page += 1


def when(stamp):
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def jobs_of(api, repo, run_id):
    path = f"repos/{repo}/actions/runs/{run_id}/jobs?filter=latest"
    return [(j["name"], j["conclusion"]) for j in paged(api, path, "jobs")]


def has_coverage(api, repo, run_id, product, coverage_job):
    conclusions = [c for n, c in jobs_of(api, repo, run_id) if n == coverage_job]
    if conclusions == ["success"]:
        return True
    if conclusions == ["skipped"]:
        return False
    artifacts = paged(api, f"repos/{repo}/actions/runs/{run_id}/artifacts?name=sonar-coverage-{product}", "artifacts")
    return any(not a["expired"] for a in artifacts)


def last_look(api, repo, oldest):
    """When the last sonar run that got through the find job was created, or None. A scan that failed after
    it still counts: re-run that job, or start sonar.yml by hand, to repeat it."""
    path = f"repos/{repo}/actions/workflows/sonar.yml/runs?branch=main&status=completed"
    for run in paged(api, path, "workflow_runs"):
        created = when(run["created_at"])
        if created < oldest:
            return None
        if run["event"] == "push":
            continue  # before RTV-16: such a run looked at its own commit only
        if (FIND_JOB, "success") in jobs_of(api, repo, run["id"]):
            return created
    return None


def find(api, repo, now, everything=False):
    """now: when the current sonar run was created."""
    oldest = now - timedelta(days=ARTIFACT_DAYS)
    since = None if everything else last_look(api, repo, oldest)
    found = {}
    for product, (workflow, coverage_job) in PRODUCTS.items():
        path = f"repos/{repo}/actions/workflows/{workflow}/runs?branch=main&event=push&status=completed"
        for run in paged(api, path, "workflow_runs"):  # newest first
            if when(run["created_at"]) < oldest:
                break
            if when(run["updated_at"]) >= now:
                continue  # completed while this run was queued or looking: the next run's window
            if not has_coverage(api, repo, run["id"], product, coverage_job):
                continue
            if since is None or when(run["updated_at"]) >= since:
                found[product] = {"run_id": str(run["id"]), "sha": run["head_sha"]}
            break
    return found


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--run-id", required=True, type=int, help="the current sonar run")
    parser.add_argument("--all", action="store_true", help="also return coverage that was already scanned")
    args = parser.parse_args(argv)
    now = when(gh_api(f"repos/{args.repo}/actions/runs/{args.run_id}")["created_at"])
    found = find(gh_api, args.repo, now, args.all)
    for product in PRODUCTS:
        hit = found.get(product)
        print(f"{product}: " + (f"run {hit['run_id']} at {hit['sha']}" if hit else "no new coverage"), file=sys.stderr)
    print("runs=" + json.dumps(found, separators=(",", ":")))


if __name__ == "__main__":
    main()
