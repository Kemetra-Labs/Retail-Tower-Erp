"""CI provenance of the Backend-Core release and the lab deploys.

release-backend-core.yml (compat-gate.cjs), deploy-lab.yml and deploy-system-lab.yml (verify-release.cjs) once
accepted a check run as proof by its name and producing app alone. Any workflow run holding `checks: write` can
create a check run named bc/fast with the github-actions slug on a main SHA, so they now bind each required check
to an Actions job of a backend-core.yml run on main for that SHA, with the rules of ci-check-gate.cjs (the guard of
the other three products). The rules are specified in ci-check-gate.test.cjs and compat-gate.test.cjs; this file
checks the wiring around them and runs the shell steps end to end against fake `gh` answers.
Runs in `python -m unittest discover -s .github/release`.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_console_lab_workflow import BASH, HAVE_BASH, ROOT, WORKFLOWS, job, read, step_script  # noqa: E402
from test_pos_release_workflow import step  # noqa: E402
from test_release_ci_guard import FAKE_GH, check_run, graph_jobs, job_for, workflow_run  # noqa: E402

RELEASE = read(WORKFLOWS / "release-backend-core.yml")
DEPLOYS = {name: read(WORKFLOWS / name) for name in ("deploy-lab.yml", "deploy-system-lab.yml")}
COMPAT_GATE = ROOT / ".github" / "release" / "compat-gate.cjs"
CI_GATE = ROOT / ".github" / "release" / "ci-check-gate.cjs"
VERIFIER = ROOT / "services" / "backend-core" / "deploy" / "lab" / "verify-release.cjs"
BC_WORKFLOW = re.search(r'^const BC_WORKFLOW = "([^"]+)";$', read(COMPAT_GATE), re.M).group(1)
CHECKS = ("bc/fast", "bc/db-integration", "bc/db-package", "bc/contracts-compat")
SHA = "a" * 40
REPO = "o/r"
READ_STEP = "Read the check runs and workflow runs of the release SHA"
GATE_STEP = "Compat guard"
RECHECK_STEP = "Re-check the compat guard before publishing"
COLLECT = {"deploy-lab.yml": "Collect release evidence", "deploy-system-lab.yml": "Collect the Backend-Core release evidence"}
HAVE_TOOLS = HAVE_BASH and bool(shutil.which("jq")) and bool(shutil.which("node"))


def scopes(job_text: str) -> list:
    block = re.search(r"^    permissions:\n((?:      .*\n)+)", job_text, re.M)
    return [re.sub(r"\s+#.*$", "", line.strip()) for line in block.group(1).splitlines()]


def required_names(text: str) -> list:
    return [json.loads(m) for m in re.findall(r"REQUIRED_CHECKS: '(\[.*\])'", text)]


def ci_required(text: str) -> list:
    return json.loads(re.search(r"CI_REQUIRED_CHECKS: '(\[.*\])'", text).group(1))


def gate_block(script: str) -> str:
    """The provenance part of a deploy collect step: from the ci-gate directory to the end of the step."""
    start = script.index('CI="$RUNNER_TEMP/ci-gate"')
    return "set -euo pipefail\n" + script[start:]


class ReleaseBackendCoreWiring(unittest.TestCase):
    def test_the_required_checks_are_backend_core_yml_jobs(self):
        # A renamed job, or a wrong workflow path, would make every release refuse forever; this catches it instead.
        self.assertEqual(BC_WORKFLOW, ".github/workflows/backend-core.yml")
        graph = graph_jobs()
        ci = read(ROOT / BC_WORKFLOW)
        found = required_names(RELEASE)
        self.assertEqual(len(found), 2, "the guard job and the publish re-check")
        for names in found:
            self.assertEqual(names, list(CHECKS))
        for name in CHECKS:
            self.assertEqual(graph.get(name), BC_WORKFLOW, f"{name} in graph.yaml")
            self.assertRegex(ci, rf"(?m)^    name: {re.escape(name)}$")

    def test_backend_core_yml_runs_on_the_trusted_full_run_events(self):
        # push to main, the nightly schedule and the main-pinned exact-SHA dispatch (RT-1471 Phase 1) are the events
        # ci-check-gate.cjs trusts; the dispatch is the proof the guard's refusal names.
        ci = read(ROOT / BC_WORKFLOW)
        self.assertRegex(ci, r"(?m)^  push:\n    branches: \[main\]$")
        self.assertRegex(ci, r"(?m)^  schedule:$")
        self.assertRegex(ci, r"(?m)^  workflow_dispatch:\n    inputs:\n      expected_sha:$")
        self.assertIn('"push", "schedule", "workflow_dispatch"', read(CI_GATE))

    def test_guard_and_publish_gain_only_actions_read(self):
        self.assertEqual(scopes(job(RELEASE, "guard")), ["contents: read", "checks: read", "actions: read"])
        self.assertEqual(scopes(job(RELEASE, "publish")),
                         ["contents: write", "packages: write", "id-token: write", "attestations: write", "checks: read", "actions: read"])
        self.assertRegex(RELEASE, r"(?m)^permissions: \{\}$")
        self.assertNotRegex(RELEASE, r"actions: write|checks: write")

    def test_both_reads_fetch_the_evidence_the_provenance_needs(self):
        for owner, name in ((job(RELEASE, "guard"), READ_STEP), (job(RELEASE, "publish"), RECHECK_STEP)):
            script = step_script(owner, name)
            with self.subTest(step=name):
                self.assertIn('commits/$SHA/check-runs?per_page=100&filter=all', script)
                self.assertIn('actions/runs?head_sha=$SHA&per_page=100', script)
                self.assertIn('actions/runs/$id/jobs?per_page=100&filter=all', script)
                self.assertEqual(script.count("--paginate"), 3)
                self.assertIn("details_url", script)
                self.assertIn("check_run_url", script)
                self.assertIn(f'select(.path == "{BC_WORKFLOW}")', script)

    def test_the_gate_gets_every_evidence_file_the_sha_and_the_repository(self):
        for owner, name in ((job(RELEASE, "guard"), GATE_STEP), (job(RELEASE, "publish"), RECHECK_STEP)):
            script = step_script(owner, name)
            with self.subTest(step=name):
                self.assertIn("node .github/release/compat-gate.cjs", script)
                for flag in ('--checks "$RUNNER_TEMP/check-runs.json"', '--runs "$RUNNER_TEMP/workflow-runs.json"',
                             '--jobs "$RUNNER_TEMP/jobs.json"', '--required "$REQUIRED_CHECKS"', '--sha "$SHA"', '--repo "$REPO"'):
                    self.assertIn(flag, script)
        self.assertIn("REPO: ${{ github.repository }}", step(job(RELEASE, "guard"), GATE_STEP))

    def test_the_publish_recheck_runs_the_gate_in_an_empty_environment(self):
        # publish holds id-token and write scopes, and the gate runs the release commit's contracts-compat parser.
        script = step_script(job(RELEASE, "publish"), RECHECK_STEP)
        self.assertIn('env -i PATH="$PATH" node .github/release/compat-gate.cjs', script)
        self.assertNotIn("env -u GH_TOKEN", script)

    def test_the_guard_checkout_holds_both_gate_scripts(self):
        # compat-gate.cjs requires ./ci-check-gate.cjs: the guard's sparse checkout must include the directory.
        checkout = step(job(RELEASE, "guard"), "Checkout the release SHA")
        self.assertRegex(checkout, r"(?m)^            \.github/release$")
        self.assertIn('require("./ci-check-gate.cjs")', read(COMPAT_GATE))


class DeployWiring(unittest.TestCase):
    def test_the_deploy_list_is_the_verifier_list_bound_to_backend_core_yml(self):
        if not shutil.which("node"):
            self.skipTest("node is needed to read the verifier's REQUIRED_CHECKS")
        out = subprocess.run(["node", "-e", f"console.log(JSON.stringify(require({json.dumps(str(VERIFIER))}).REQUIRED_CHECKS))"],
                             capture_output=True, text=True, check=True).stdout
        verifier = json.loads(out)
        self.assertEqual(verifier, list(CHECKS))
        for name, text in DEPLOYS.items():
            with self.subTest(workflow=name):
                self.assertEqual(ci_required(text), [{"name": n, "workflow": BC_WORKFLOW} for n in verifier])

    def test_the_preflight_already_holds_the_read_scopes_and_gains_nothing(self):
        for name, text in DEPLOYS.items():
            with self.subTest(workflow=name):
                pre = scopes(job(text, "preflight"))
                self.assertIn("checks: read", pre)
                self.assertIn("actions: read", pre)
                self.assertNotRegex(text, r"actions: write|checks: write")

    def test_the_collect_step_runs_the_gate_and_records_a_refusal_for_the_verifier(self):
        for name, text in DEPLOYS.items():
            script = step_script(text, COLLECT[name])
            with self.subTest(workflow=name):
                self.assertIn('commits/$SHA/check-runs?per_page=100&filter=all', script)
                self.assertIn('actions/runs?head_sha=$SHA&per_page=100', script)
                self.assertIn('actions/runs/$id/jobs?per_page=100&filter=all', script)
                self.assertIn('env -i PATH="$PATH" node "$SRC/.github/release/ci-check-gate.cjs"', script)
                # $SRC is the main checkout: the workspace root, where "Checkout main" puts it (no path:)
                self.assertIn("SRC: ${{ github.workspace }}", step(text, COLLECT[name]))
                checkout = step(text, "Checkout main")
                self.assertNotRegex(checkout, r"(?m)^          path:")
                for flag in ('--required "$CI_REQUIRED_CHECKS"', '--sha "$SHA"', '--repo "$REPO"'):
                    self.assertIn(flag, script)
                self.assertIn('>> "$EVIDENCE/collect-error.txt"', gate_block(script))
                # the verifier runs after the collection, from the same main checkout
                self.assertLess(text.index(f"- name: {COLLECT[name]}"), text.index("deploy/lab/verify-release.cjs \\"))
                # the name-and-slug evidence the verifier still reads is unchanged
                self.assertIn('gh api --paginate "repos/$REPO/commits/$SHA/check-runs?per_page=100" \\', script)


@unittest.skipUnless(HAVE_TOOLS, "bash, jq and node are needed")
class ProvenanceSteps(unittest.TestCase):
    """The shell steps, run for real against fake `gh` answers (the raw GitHub shapes, so the jq projections run)."""

    def fake_gh(self, base: Path, checks, runs, jobs=None) -> Path:
        (base / "bin").mkdir()
        gh = base / "bin" / "gh"
        gh.write_text(FAKE_GH, encoding="utf-8", newline="\n")
        gh.chmod(0o755)
        data = base / "data"
        data.mkdir()
        (data / "check-runs.json").write_text(json.dumps({"check_runs": checks}), encoding="utf-8")
        (data / "runs.json").write_text(json.dumps({"workflow_runs": runs}), encoding="utf-8")
        all_jobs = jobs if jobs is not None else [job_for(c) for c in checks]
        for r in runs:
            mine = [j for j in all_jobs if j["run_id"] == r["id"]]
            (data / f"jobs-{r['id']}.json").write_text(json.dumps({"jobs": mine}), encoding="utf-8")
        return data

    def env(self, base: Path, data: Path, **extra) -> dict:
        return {"PATH": f"{base / 'bin'}{os.pathsep}{os.environ.get('PATH', '')}", "REPO": REPO, "SHA": SHA, "GH_TOKEN": "x",
                "FAKE_GH_DATA": data.as_posix(), "RUNNER_TEMP": (base / "runner").as_posix(), **extra}

    @staticmethod
    def green():
        return [check_run(name, 100) for name in CHECKS], [workflow_run(100, BC_WORKFLOW)]

    @staticmethod
    def spoofed():
        """The genuine bc/fast failed; a newer green bc/fast check run comes from another workflow's run."""
        checks = [check_run(name, 100, **({"conclusion": "failure"} if name == "bc/fast" else {})) for name in CHECKS]
        spoof = check_run("bc/fast", 200, started_at="2026-11-20T11:00:00Z")
        return [*checks, spoof], [workflow_run(100, BC_WORKFLOW), workflow_run(200, ".github/workflows/evil.yml", head_branch="claude/x")]

    def release_tree(self, work: Path) -> None:
        """compat-gate.cjs, ci-check-gate.cjs and a minimal Backend-Core contracts-compat (stub parser, fresh fleet)."""
        (work / ".github" / "release").mkdir(parents=True)
        shutil.copy(COMPAT_GATE, work / ".github" / "release" / "compat-gate.cjs")
        shutil.copy(CI_GATE, work / ".github" / "release" / "ci-check-gate.cjs")
        compat = work / "services" / "backend-core" / "contracts-compat"
        (compat / "lib").mkdir(parents=True)
        (compat / "replay").mkdir()
        (compat / "lib" / "evaluate.mjs").write_text(
            "export const FRESHNESS_DAYS = 36500;\nexport function validateStructure() { return []; }\n"
            "export function snapshotId(s) { return s.pin; }\n", encoding="utf-8")
        (compat / "lib" / "yaml-subset.mjs").write_text("export function parseYamlSubset(t) { return JSON.parse(t); }\n", encoding="utf-8")
        (compat / "lib" / "replay.mjs").write_text('export const PROVENANCE = ["synthetic", "recorded"];\n', encoding="utf-8")
        (compat / "pos-supported.yaml").write_text(json.dumps({"fleet_baseline": {"captured_at": "2026-11-20T00:00:00Z"}, "supported": []}),
                                                   encoding="utf-8")

    def run_release(self, step_owner: str, steps, checks, runs, jobs=None):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            data = self.fake_gh(base, checks, runs, jobs)
            (base / "runner").mkdir()
            work = base / "work"
            self.release_tree(work)
            out = base / "out.txt"
            env = self.env(base, data, GITHUB_OUTPUT=out.as_posix(), GITHUB_STEP_SUMMARY=(base / "summary.md").as_posix(),
                           GITHUB_SHA=SHA, REQUIRED_CHECKS=json.dumps(list(CHECKS)))
            results = []
            for name in steps:
                result = subprocess.run([BASH, "-c", step_script(job(RELEASE, step_owner), name)], capture_output=True, text=True,
                                        check=False, env=env, cwd=work)
                results.append(result)
                if result.returncode != 0:
                    break
            return results, out.read_text(encoding="utf-8") if out.exists() else ""

    def test_the_release_guard_passes_genuine_runs_and_refuses_a_spoofed_check_run(self):
        results, verdict = self.run_release("guard", (READ_STEP, GATE_STEP), *self.green())
        self.assertEqual([r.returncode for r in results], [0, 0], "\n".join(r.stdout + r.stderr for r in results))
        self.assertIn("verdict=PASS", verdict)
        results, verdict = self.run_release("guard", (READ_STEP, GATE_STEP), *self.spoofed())
        self.assertEqual(results[0].returncode, 0, results[0].stderr)
        self.assertNotEqual(results[1].returncode, 0, "the guard accepted a spoofed check run")
        self.assertIn("verdict=REFUSED", verdict)
        self.assertIn("is not from a trusted .github/workflows/backend-core.yml run", results[1].stdout)

    def test_the_release_guard_refuses_a_pull_request_run_and_a_forged_check_run(self):
        checks, _ = self.green()
        results, verdict = self.run_release("guard", (READ_STEP, GATE_STEP), checks,
                                            [workflow_run(100, BC_WORKFLOW, event="pull_request", head_branch="feature")])
        self.assertNotEqual(results[-1].returncode, 0)
        self.assertIn("verdict=REFUSED", verdict)
        real = checks[0]
        forged = check_run("bc/fast", 100, started_at="2026-11-20T11:00:00Z")
        forged["details_url"] = real["details_url"]
        results, verdict = self.run_release("guard", (READ_STEP, GATE_STEP), [*checks, forged], [workflow_run(100, BC_WORKFLOW)],
                                            jobs=[job_for(c) for c in checks])
        self.assertNotEqual(results[-1].returncode, 0)
        self.assertIn("its id", results[-1].stdout)

    def test_the_publish_recheck_passes_and_refuses_for_real(self):
        results, _ = self.run_release("publish", (RECHECK_STEP,), *self.green())
        self.assertEqual(results[0].returncode, 0, results[0].stdout + results[0].stderr)
        self.assertIn("POS compat gate: PASS", results[0].stdout)
        results, _ = self.run_release("publish", (RECHECK_STEP,), *self.spoofed())
        self.assertNotEqual(results[0].returncode, 0, "the publish re-check accepted a spoofed check run")
        self.assertIn("bc/fast", results[0].stdout)

    def run_deploy(self, name: str, checks, runs, jobs=None):
        script = gate_block(step_script(DEPLOYS[name], COLLECT[name]))
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            data = self.fake_gh(base, checks, runs, jobs)
            (base / "runner").mkdir()
            src = base / "src"
            (src / ".github" / "release").mkdir(parents=True)
            shutil.copy(CI_GATE, src / ".github" / "release" / "ci-check-gate.cjs")
            evidence = base / "runner" / "evidence"
            evidence.mkdir()
            env = self.env(base, data, SRC=src.as_posix(), EVIDENCE=evidence.as_posix(), CI_REQUIRED_CHECKS=json.dumps(ci_required(DEPLOYS[name])))
            result = subprocess.run([BASH, "-c", script], capture_output=True, text=True, check=False, env=env, cwd=base)
            errors = evidence / "collect-error.txt"
            return result, errors.read_text(encoding="utf-8") if errors.exists() else None

    def test_the_deploy_collection_records_no_refusal_for_genuine_runs(self):
        for name in DEPLOYS:
            with self.subTest(workflow=name):
                result, errors = self.run_deploy(name, *self.green())
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIsNone(errors, errors)
                self.assertIn("Release CI check gate: PASS", result.stdout)

    def test_the_deploy_collection_records_a_spoofed_check_run_as_a_refusal(self):
        checks, _ = self.green()
        cases = {
            "another workflow on a branch": self.spoofed(),
            "a pull_request run": (checks, [workflow_run(100, BC_WORKFLOW, event="pull_request", head_branch="feature")]),
            "a run on another branch": (checks, [workflow_run(100, BC_WORKFLOW, head_branch="claude/x")]),
        }
        for name in DEPLOYS:
            for label, (case_checks, case_runs) in cases.items():
                with self.subTest(workflow=name, case=label):
                    result, errors = self.run_deploy(name, case_checks, case_runs)
                    # the step itself goes on (the verifier still runs and writes the refused ledger)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    self.assertIsNotNone(errors, "no refusal was recorded")
                    self.assertIn("CI provenance (ci-check-gate.cjs): check 'bc/", errors)
                    self.assertIn("are not proven by backend-core.yml runs on main", errors)
                    self.assertNotRegex(errors, r"(?m)^::")

    def test_an_unanswered_api_read_stops_the_collection(self):
        # A failed read is not a pass: set -e stops the step (in the workflow the ERR trap records the line).
        for name in DEPLOYS:
            with self.subTest(workflow=name), tempfile.TemporaryDirectory() as tmp:
                base = Path(tmp)
                data = self.fake_gh(base, *self.green())
                (data / "runs.json").unlink()
                (base / "runner").mkdir()
                env = self.env(base, data, SRC=base.as_posix(), EVIDENCE=(base / "runner").as_posix(),
                               CI_REQUIRED_CHECKS=json.dumps(ci_required(DEPLOYS[name])))
                result = subprocess.run([BASH, "-c", gate_block(step_script(DEPLOYS[name], COLLECT[name]))], capture_output=True,
                                        text=True, check=False, env=env, cwd=base)
                self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
