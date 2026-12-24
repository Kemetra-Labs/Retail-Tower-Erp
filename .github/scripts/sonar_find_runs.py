"""Find the product runs whose coverage sonar.yml has not scanned yet (RTV-16).

sonar.yml used to start on every push and hold a runner for up to 55 minutes while the product
workflows finished. It now runs on a schedule, and this script looks once and exits: it never waits.

For each product: the newest completed push run on main whose plan selected the coverage job.
 - A run the plan gave no coverage job (affected-only main CI, RT-1471 Phase 3) is passed over, so the
   product's last real coverage is used. "Not selected" needs all three: the `plan` job succeeded, the
   coverage job was skipped, and no job ended other than success or skipped. A failed upstream job (a POS
   test shard) also leaves the coverage job skipped, and must not read as "not selected". Any other run is
   returned, so a missing coverage artifact still fails that product's scan.
 - It is returned only if it completed after the last sonar run that looked (--all returns it anyway).
   The newest selected run is chosen before that check, so an older run that finishes late never
   replaces a newer analysis.

Any API error exits non-zero. A sonar run that failed here did not look, so the next one covers its window.
"""

import argparse
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone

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


def not_selected(jobs, coverage_job):
    return ([c for n, c in jobs if n == "plan"] == ["success"]
            and [c for n, c in jobs if n == coverage_job] == ["skipped"]
            and all(c in ("success", "skipped") for _, c in jobs))


def last_look(api, repo, oldest):
    """When the last sonar run that got through the find job was created, or None."""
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
    oldest = now - timedelta(days=ARTIFACT_DAYS)
    since = None if everything else last_look(api, repo, oldest)
    found = {}
    for product, (workflow, coverage_job) in PRODUCTS.items():
        path = f"repos/{repo}/actions/workflows/{workflow}/runs?branch=main&event=push&status=completed"
        for run in paged(api, path, "workflow_runs"):  # newest first
            if when(run["created_at"]) < oldest:
                break
            if not_selected(jobs_of(api, repo, run["id"]), coverage_job):
                continue
            if since is None or when(run["updated_at"]) >= since:
                found[product] = {"run_id": str(run["id"]), "sha": run["head_sha"]}
            break
    return found


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--all", action="store_true", help="also return coverage that was already scanned")
    args = parser.parse_args(argv)
    found = find(gh_api, args.repo, datetime.now(timezone.utc), args.all)
    for product in PRODUCTS:
        hit = found.get(product)
        print(f"{product}: " + (f"run {hit['run_id']} at {hit['sha']}" if hit else "no new coverage"), file=sys.stderr)
    print("runs=" + json.dumps(found, separators=(",", ":")))


if __name__ == "__main__":
    main()
