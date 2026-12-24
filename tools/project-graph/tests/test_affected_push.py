"""RT-1471 Phase 3: affected-only CI on a push to main.

A push is classified by its first-parent diff (`parent..sha`) with the same rules as a pull request.
Every uncertainty selects FULL: no parent, a base that is not the first parent, a diff that cannot be read,
an empty diff, and every existing fail-closed rule (unknown path, invalid graph, policy change).
The nightly `schedule` and an owner-pinned `workflow_dispatch` stay FULL.

Offline only: the evaluator in memory, the CLI and the plan action's commit-resolution step in throwaway
git repositories. Nothing is dispatched."""

import importlib.util
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone

import yaml

import support
from pgraph import evaluate as ev
from pgraph.graph import load_graph

REPO_ROOT = support.PG_ROOT.parents[1]
ACTION = REPO_ROOT / ".github/actions/pgraph-plan/action.yml"
BASH = shutil.which("bash")
GIT = shutil.which("git")
GRAPH = load_graph(support.trusted_text())
ALWAYS = set(GRAPH["always_jobs"])
E2E = GRAPH["e2e_job"]


def _plan(event, paths, base=support.BASE, head=support.HEAD, diff_error=False):
    return ev.evaluate(ev.EvalInput(
        event=event, base_sha=base, head_sha=head,
        changes=support.changes([{"status": "M", "path": p} for p in paths]),
        trusted_text=support.trusted_text(), diff_error=diff_error,
        workflow_jobs=dict(GRAPH["jobs"]),
    ))


def _product_jobs(name):
    return set(GRAPH["products"][name]["ci_jobs"])


class PushSelectionTests(unittest.TestCase):

    def test_a_one_product_push_runs_that_product_the_always_jobs_and_e2e_only(self):
        plan = _plan("push", ["apps/pos/src/main/index.ts"])
        self.assertFalse(plan["select_all"], plan["select_all_reasons"])
        self.assertEqual(plan["graph_validation"]["status"], "pass")
        self.assertEqual([p for p, v in plan["products"].items() if v["run"]], ["pos"])
        others = set(GRAPH["jobs"]) - _product_jobs("pos") - ALWAYS - {E2E}
        self.assertEqual(set(plan["needed_jobs"]) & others, set())
        self.assertTrue(set(plan["needed_jobs"]) <= _product_jobs("pos") | ALWAYS | {E2E})
        self.assertIn("PUSH_FIRST_PARENT_DIFF", plan["notes"])
        self.assertNotIn("FULL_RUN_EVENT", plan["notes"])

    def test_a_push_selects_exactly_what_the_same_diff_selects_on_a_pull_request(self):
        for paths in (["apps/pos/src/main/index.ts"],
                      ["apps/admin-console/src/x.ts", "integrations/erpnext-connector/x.py"],
                      ["services/backend-core/packages/contracts/openapi/x.yaml"],
                      ["apps/pos/docs/a.md"], ["README.md"]):
            with self.subTest(paths=paths):
                push, pr = _plan("push", paths), _plan("pull_request", paths)
                self.assertEqual(sorted(push["needed_jobs"]), sorted(pr["needed_jobs"]))
                self.assertEqual(push["select_all"], pr["select_all"])

    def test_schedule_and_dispatch_stay_full_whatever_the_diff(self):
        for event in ("schedule", "workflow_dispatch"):
            with self.subTest(event):
                plan = _plan(event, ["apps/pos/docs/a.md"])
                self.assertTrue(plan["select_all"])
                self.assertIn("FULL_RUN_EVENT", plan["select_all_reasons"])
                self.assertEqual(sorted(plan["needed_jobs"]), sorted(GRAPH["jobs"]))


class PushFailClosedTests(unittest.TestCase):
    """Each uncertainty selects every graph job."""

    def _assert_full(self, plan, reason):
        self.assertTrue(plan["select_all"])
        self.assertIn(reason, plan["select_all_reasons"])
        self.assertEqual(sorted(plan["needed_jobs"]), sorted(GRAPH["jobs"]))

    def test_no_parent_is_full(self):
        # the plan action passes base == head when it cannot prove a single-commit first-parent push
        self._assert_full(_plan("push", ["apps/pos/docs/a.md"], base=support.HEAD), "PUSH_NO_PARENT")

    def test_an_empty_diff_is_full(self):
        self._assert_full(_plan("push", []), "PUSH_EMPTY_DIFF")

    def test_an_unreadable_diff_is_full(self):
        self._assert_full(_plan("push", [], diff_error=True), "DIFF_UNAVAILABLE")

    def test_an_unknown_path_is_full(self):
        self._assert_full(_plan("push", ["NEW-TOP-LEVEL/x"]), "UNKNOWN_PATH")

    def test_a_policy_path_is_full(self):
        self._assert_full(_plan("push", ["tools/project-graph/graph.yaml"]), "CLASS_POLICY")

    def test_an_invalid_trusted_graph_is_full(self):
        plan = ev.evaluate(ev.EvalInput(
            event="push", base_sha=support.BASE, head_sha=support.HEAD,
            changes=support.changes([{"status": "M", "path": "apps/pos/docs/a.md"}]),
            trusted_text=support.trusted_text(), workflow_jobs={}))
        self.assertTrue(plan["select_all"])
        self.assertIn("GRAPH_INVALID", plan["graph_validation"]["reasons"])


def _git(cwd, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    return subprocess.run([GIT, *args], cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout.strip()


@unittest.skipUnless(BASH and GIT, "bash and git are required")
class PlanActionPushRefsTests(unittest.TestCase):
    """The plan action's commit resolution for push, run for real: base is the first parent only for a
    single-commit, non-forced push to main whose `before` is that parent; otherwise base == head (FULL)."""

    @classmethod
    def setUpClass(cls):
        step = [s for s in yaml.safe_load(ACTION.read_text(encoding="utf-8"))["runs"]["steps"]
                if s.get("id") == "refs"][0]
        cls.script = step["run"]
        cls.repo = tempfile.mkdtemp()
        _git(cls.repo, "init", "-q", "-b", "main")
        shas = []
        for i in range(3):
            pathlib.Path(cls.repo, "f").write_text(str(i), encoding="utf-8")
            _git(cls.repo, "add", "f")
            _git(cls.repo, "commit", "-q", "-m", str(i))
            shas.append(_git(cls.repo, "rev-parse", "HEAD"))
        cls.root, cls.parent, cls.sha = shas

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.repo, ignore_errors=True)

    def _run(self, **env):
        out = pathlib.Path(self.repo, "out.txt")
        out.write_text("", encoding="utf-8")
        base = {"PATH": os.environ["PATH"], "GITHUB_OUTPUT": str(out), "PR_BASE": "", "PR_HEAD": "",
                "SHA": self.sha, "REF": "refs/heads/main", "EXPECTED_SHA": "", "EVENT": "push",
                "BEFORE": self.parent, "FORCED": "false"}
        base.update(env)
        proc = subprocess.run([BASH, "-c", self.script], cwd=self.repo, env=base, capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)
        return dict(line.split("=", 1) for line in out.read_text(encoding="utf-8").splitlines())

    def test_a_single_commit_push_uses_the_first_parent(self):
        self.assertEqual(self._run(), {"base": self.parent, "head": self.sha})

    def test_every_uncertain_push_falls_back_to_full(self):
        for label, env in (("multi-commit push", {"BEFORE": self.root}),
                           ("new branch", {"BEFORE": "0" * 40}),
                           ("missing before", {"BEFORE": ""}),
                           ("junk before", {"BEFORE": "main; rm -rf /"}),
                           ("forced", {"FORCED": "true"}),
                           ("forced unknown", {"FORCED": ""}),
                           ("not main", {"REF": "refs/heads/feature"}),
                           ("root commit", {"SHA": self.root, "BEFORE": "0" * 40})):
            with self.subTest(label):
                got = self._run(**env)
                self.assertEqual(got["base"], got["head"])
                self.assertEqual(got["head"], env.get("SHA", self.sha))


@unittest.skipUnless(GIT, "git is required")
class CliFirstParentTests(unittest.TestCase):
    """`cli.changes_for` trusts a push base only if it is the head's first parent. Run on a throwaway
    repository (CI checks this repository out at depth 1), with a true merge commit:

        root - a ------- m        m = merge of b into a, first parent a
                \       /
                 b ----
    """

    @classmethod
    def setUpClass(cls):
        from pgraph import cli, gitio
        cls.cli, cls.gitio = cli, gitio
        cls.repo = tempfile.mkdtemp()
        r = cls.repo
        _git(r, "init", "-q", "-b", "main")

        def commit(name, text):
            pathlib.Path(r, name).write_text(text, encoding="utf-8")
            _git(r, "add", name)
            _git(r, "commit", "-q", "-m", name)
            return _git(r, "rev-parse", "HEAD")
        cls.root = commit("root.txt", "r")
        cls.a = commit("a.txt", "a")
        _git(r, "checkout", "-q", "-b", "side", cls.root)
        cls.b = commit("b.txt", "b")
        _git(r, "checkout", "-q", "main")
        _git(r, "merge", "-q", "--no-ff", "-m", "merge", "side")
        cls.m = _git(r, "rev-parse", "HEAD")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.repo, ignore_errors=True)

    def _paths(self, base, head):
        _, changes = self.cli.changes_for(self.repo, "push", base, head)
        return sorted(c.path for c in changes)

    def test_a_first_parent_base_gives_its_diff(self):
        self.assertEqual(self._paths(self.root, self.a), ["a.txt"])

    def test_a_merge_is_judged_on_everything_it_brings_to_its_first_parent(self):
        self.assertEqual(self._paths(self.a, self.m), ["b.txt"])

    def test_any_other_base_is_refused(self):
        for label, base, head in (("second parent", self.b, self.m), ("grandparent", self.root, self.m),
                                  ("unknown base", "f" * 40, self.a), ("root head", self.a, self.root),
                                  ("unknown head", self.a, "e" * 40)):
            with self.subTest(label):
                with self.assertRaises(self.gitio.DiffUnavailable):
                    self.cli.changes_for(self.repo, "push", base, head)

    def test_base_equal_to_head_is_left_to_the_evaluator(self):
        # the plan action's "not one first-parent commit" signal: an empty diff, PUSH_NO_PARENT in evaluate
        self.assertEqual(self._paths(self.m, self.m), [])

    def test_pull_requests_are_unchanged(self):
        diff_base, _ = self.cli.changes_for(self.repo, "pull_request", self.a, self.b)
        self.assertEqual(diff_base, self.root)


SONAR = REPO_ROOT / ".github/workflows/sonar.yml"
SONAR_SCRIPTS = REPO_ROOT / ".github/scripts"
SELECTED_STEP = "Is there new coverage for ${{ matrix.product }}?"
SWITCH_STEP = "Switch the source to the measured commit"
COVERAGE_JOBS = {"pos": "pos/test", "admin-console": "admin/build-test",
                 "backend-core": "bc/db-integration", "erpnext-connector": "connector/unit-tests-and-lint"}


def _load_finder():
    spec = importlib.util.spec_from_file_location("sonar_find_runs", SONAR_SCRIPTS / "sonar_find_runs.py")
    module = importlib.util.module_from_spec(spec)
    before, sys.dont_write_bytecode = sys.dont_write_bytecode, True  # no __pycache__ under .github/scripts
    try:
        spec.loader.exec_module(module)
    finally:
        sys.dont_write_bytecode = before
    return module


FINDER = _load_finder()


class SonarConfigTests(unittest.TestCase):
    """RTV-16: Sonar runs hourly, looks once and never holds a runner while other workflows finish. No PR
    can reach it, and it still skips a product whose coverage job the plan did not select (RT-1471)."""

    def setUp(self):
        self.wf = yaml.safe_load(SONAR.read_text(encoding="utf-8"))
        self.scan = self.wf["jobs"]["scan"]

    def test_triggers_and_jobs(self):
        on = self.wf.get("on", self.wf.get(True))
        self.assertEqual(sorted(on), ["schedule", "workflow_dispatch"])
        self.assertEqual(sorted(self.wf["jobs"]), ["find", "scan"])

    def test_nothing_waits_and_an_empty_result_starts_no_scan(self):
        self.assertNotIn("sleep", SONAR.read_text(encoding="utf-8"))
        self.assertNotIn("sleep", (SONAR_SCRIPTS / "sonar_find_runs.py").read_text(encoding="utf-8"))
        self.assertEqual(self.scan["needs"], "find")
        self.assertEqual(self.scan["if"], "needs.find.outputs.runs != '{}'")

    def test_only_main_is_scanned_and_find_reads_no_secret(self):
        self.assertEqual(self.wf["jobs"]["find"]["if"], "github.ref == 'refs/heads/main'")
        self.assertNotIn("secrets", json.dumps(self.wf["jobs"]["find"]))

    def test_the_finder_and_the_matrix_agree_on_products_and_job_names(self):
        self.assertEqual({p: job for p, (_, job) in FINDER.PRODUCTS.items()}, COVERAGE_JOBS)
        self.assertEqual({e["product"] for e in self.scan["strategy"]["matrix"]["include"]}, set(COVERAGE_JOBS))
        self.assertEqual(self.wf["jobs"]["find"]["name"], FINDER.FIND_JOB)
        for product, (workflow, job) in FINDER.PRODUCTS.items():
            with self.subTest(product):
                jobs = yaml.safe_load((REPO_ROOT / ".github/workflows" / workflow).read_text(encoding="utf-8"))["jobs"]
                owner = [j for j in jobs.values() if j.get("name") == job]
                self.assertEqual(len(owner), 1)
                self.assertIn(f"sonar-coverage-{product}", json.dumps(owner[0]))

    def test_every_step_after_the_decision_runs_only_when_it_says_scan(self):
        self.assertEqual(self.scan["steps"][0]["name"], SELECTED_STEP)
        self.assertGreater(len(self.scan["steps"]), 1)
        for step in self.scan["steps"][1:]:
            with self.subTest(step=step.get("name")):
                self.assertEqual(step.get("if"), "steps.selected.outputs.scan == 'true'")

    def test_the_scan_uses_the_commit_the_coverage_was_measured_on(self):
        checkout = [s for s in self.scan["steps"] if str(s.get("uses", "")).startswith("actions/checkout@")]
        self.assertEqual([s["with"]["ref"] for s in checkout], ["refs/heads/main"])
        self.assertIn("-Dsonar.scm.revision=${{ steps.selected.outputs.sha }}", self.scan["steps"][-1]["with"]["args"])

    def test_nothing_from_the_measured_commit_is_executed(self):
        names = [s.get("name") for s in self.scan["steps"]]
        after = self.scan["steps"][names.index(SWITCH_STEP) + 1:]
        self.assertEqual([s["uses"].split("@")[0] for s in after if "uses" in s],
                         ["actions/download-artifact", "SonarSource/sonarqube-scan-action"])
        # Every shell command after the switch must be one of these; the only script is the tip's copy.
        allowed = re.compile("|".join((
            r'set -euo pipefail',
            r'mkdir -p "\$BASE_DIR/\.sonar-coverage"',
            r'args=\(\)',
            r'\[ -n "\$[A-Z_]+" \] && args\+=\(--[a-z-]+ "\$[A-Z_]+"\)',
            r'python3 "\$SONAR_TOOLS/sonar_coverage_prep\.py" [^;&|`(]* \| tee "\$RUNNER_TEMP/prep\.txt"',
            r'\{ echo "### \$PRODUCT coverage import"; echo; echo "\\`\$\(cat "\$RUNNER_TEMP/prep\.txt"\)\\`"; \} '
            r'>> "\$GITHUB_STEP_SUMMARY"',
            r'cp "\$SONAR_TOOLS/\$PRODUCT\.properties" "\$BASE_DIR/sonar-project\.properties"')))
        for step in after:
            for command in step.get("run", "").replace("\\\n", " ").splitlines():
                with self.subTest(step=step.get("name"), command=command):
                    self.assertIsNotNone(allowed.fullmatch(command.strip()))
        for command in ("python3 tools/build.py", "npm ci", "./x.sh && set -euo pipefail", 'mkdir -p "x"; ./x.sh'):
            self.assertIsNone(allowed.fullmatch(command))


@unittest.skipUnless(BASH and GIT, "bash and git are required")
class SonarSwitchStepTests(unittest.TestCase):
    """The switch to the measured commit, run for real in a throwaway repository."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = pathlib.Path(tmp.name, "repo")
        self.tools = pathlib.Path(tmp.name, "tools")
        for path in (".github/scripts/sonar_coverage_prep.py", ".github/sonar/pos.properties"):
            (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
        self._git("init", "-q", "-b", "main")
        self.old = self._commit("old")
        self._git("checkout", "-q", "-b", "other")
        self.stray = self._commit("stray")
        self._git("checkout", "-q", "main")
        self.tip = self._commit("tip")

    def _git(self, *args):
        return subprocess.run([GIT, "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=self.repo,
                              check=True, capture_output=True, text=True).stdout.strip()

    def _commit(self, text):
        for path in (".github/scripts/sonar_coverage_prep.py", ".github/sonar/pos.properties"):
            (self.repo / path).write_text(text, encoding="utf-8")
        self._git("add", ".github")
        self._git("commit", "-q", "-m", text)
        return self._git("rev-parse", "HEAD")

    def _run(self, sha):
        steps = yaml.safe_load(SONAR.read_text(encoding="utf-8"))["jobs"]["scan"]["steps"]
        script = [s for s in steps if s.get("name") == SWITCH_STEP][0]["run"]
        env = {**os.environ, "SHA": sha, "PRODUCT": "pos", "SONAR_TOOLS": str(self.tools)}
        return subprocess.run([BASH, "-c", script], cwd=self.repo, env=env, capture_output=True, text=True).returncode

    def test_an_older_commit_of_main_is_checked_out_and_the_tools_stay_those_of_the_tip(self):
        self.assertEqual(self._run(self.old), 0)
        self.assertEqual(self._git("rev-parse", "HEAD"), self.old)
        for name in ("sonar_coverage_prep.py", "pos.properties"):
            self.assertEqual((self.tools / name).read_text(encoding="utf-8"), "tip")

    def test_a_commit_that_is_not_part_of_main_is_refused(self):
        for sha in (self.stray, "a" * 40):
            with self.subTest(sha):
                self.assertNotEqual(self._run(sha), 0)
                self.assertEqual(self._git("rev-parse", "HEAD"), self.tip)


@unittest.skipUnless(BASH, "bash is required")
class SonarSelectedStepTests(unittest.TestCase):
    """The scan job's first step, run for real."""

    def _run(self, run_id, sha):
        scan = yaml.safe_load(SONAR.read_text(encoding="utf-8"))["jobs"]["scan"]
        with tempfile.TemporaryDirectory() as tmp:
            out = pathlib.Path(tmp, "out.txt")
            out.write_text("", encoding="utf-8")
            env = {"PATH": os.environ["PATH"], "GITHUB_OUTPUT": str(out), "RUN_ID": run_id, "SHA": sha}
            proc = subprocess.run([BASH, "-c", scan["steps"][0]["run"]], env=env, capture_output=True, text=True)
            return proc.returncode, out.read_text(encoding="utf-8").split()

    def test_new_coverage_is_scanned(self):
        self.assertEqual(self._run("12", "a" * 40), (0, ["scan=true", "run_id=12", "sha=" + "a" * 40]))

    def test_no_new_coverage_is_a_green_skip(self):
        self.assertEqual(self._run("", ""), (0, ["scan=false"]))

    def test_a_malformed_value_fails(self):
        for run_id, sha in (("12", ""), ("", "a" * 40), ("12", "main"), ("x", "a" * 40)):
            with self.subTest(run_id=run_id, sha=sha):
                code, out = self._run(run_id, sha)
                self.assertNotEqual(code, 0)
                self.assertEqual(out, [])


class SonarFinderTests(unittest.TestCase):
    """The finder against a fake API. Hours are on one day; NOW is 12:00."""

    NOW = datetime(2026, 12, 24, 12, tzinfo=timezone.utc)
    GREEN = [("plan", "success"), ("pos/test", "success")]
    UNSELECTED = [("plan", "success"), ("pos/static", "skipped"), ("pos/test", "skipped")]
    LOOKED = [("sonar/find", "success"), ("sonar/pos", "success")]

    @staticmethod
    def _at(hour, day=24):
        return f"2026-12-{day}T{hour:02d}:00:00Z"

    def _run(self, rid, created, updated, event="push", day=24):
        return {"id": rid, "head_sha": f"{rid:040x}", "event": event,
                "created_at": self._at(created, day), "updated_at": self._at(updated, day)}

    def _find(self, pos, sonar=(), everything=False, artifacts=(), now=NOW):
        """pos and sonar: lists of (run, jobs), newest first. artifacts: run id -> expired."""
        jobs = {run["id"]: rows for run, rows in [*pos, *sonar]}

        def api(path):
            page = int(path.rsplit("page=", 1)[1])
            if "/jobs?" in path:
                rows = [{"name": n, "conclusion": c} for n, c in jobs[int(path.split("/runs/")[1].split("/")[0])]]
                key = "jobs"
            elif "/artifacts?" in path:
                self.assertIn("name=sonar-coverage-pos&", path)
                run_id = int(path.split("/runs/")[1].split("/")[0])
                rows, key = [{"expired": x} for r, x in dict(artifacts).items() if r == run_id], "artifacts"
            else:
                rows = [r for r, _ in (pos if "/pos.yml/" in path else sonar if "/sonar.yml/" in path else [])]
                key = "workflow_runs"
            return {key: rows[(page - 1) * 100:page * 100]}

        got = FINDER.find(api, "o/r", now, everything)
        self.assertLessEqual(set(got), {"pos"})
        return int(got["pos"]["run_id"]) if got else None

    def test_the_newest_run_with_coverage_wins(self):
        pos = [(self._run(3, 9, 10), self.UNSELECTED), (self._run(2, 8, 9), self.GREEN), (self._run(1, 7, 8), self.GREEN)]
        self.assertEqual(self._find(pos), 2)

    def test_coverage_that_an_earlier_look_saw_is_not_scanned_again(self):
        pos = [(self._run(2, 8, 9), self.GREEN)]
        sonar = [(self._run(50, 10, 11, "schedule"), self.LOOKED)]
        self.assertIsNone(self._find(pos, sonar))
        self.assertEqual(self._find(pos, sonar, everything=True), 2)

    def test_coverage_that_finished_after_the_last_look_is_scanned(self):
        sonar = [(self._run(50, 10, 11, "schedule"), self.LOOKED)]
        self.assertEqual(self._find([(self._run(2, 8, 11), self.GREEN)], sonar), 2)
        self.assertEqual(self._find([(self._run(2, 8, 10), self.GREEN)], sonar), 2)

    def test_coverage_that_completes_while_a_look_is_under_way_is_handed_over_once_by_the_next_look(self):
        # NOW (12:00) is when this sonar run was created; run 3 completed after that.
        late = (self._run(3, 9, 13), self.GREEN)
        self.assertIsNone(self._find([late]))
        self.assertIsNone(self._find([late], everything=True))
        self.assertIsNone(self._find([(self._run(3, 9, 12), self.GREEN)]))
        self.assertEqual(self._find([late, (self._run(2, 8, 9), self.GREEN)]), 2)
        this_look = (self._run(50, 12, 14, "schedule"), self.LOOKED)
        self.assertEqual(self._find([late], [this_look], now=self.NOW.replace(hour=14)), 3)
        next_look = (self._run(51, 14, 15, "schedule"), self.LOOKED)
        self.assertIsNone(self._find([late], [next_look, this_look], now=self.NOW.replace(hour=16)))

    def test_an_older_run_that_finishes_late_does_not_replace_a_newer_analysis(self):
        pos = [(self._run(3, 8, 9), self.GREEN), (self._run(2, 7, 11), self.GREEN)]
        self.assertIsNone(self._find(pos, [(self._run(50, 10, 11, "schedule"), self.LOOKED)]))

    def test_only_a_sonar_run_that_got_through_find_counts_as_a_look(self):
        pos = [(self._run(2, 7, 9), self.GREEN)]
        failed = (self._run(51, 10, 10, "schedule"), [("sonar/find", "failure"), ("sonar/pos", "skipped")])
        no_jobs = (self._run(52, 11, 11, "schedule"), [])
        old_push = (self._run(53, 11, 11, "push"), [("sonar/find", "success")])
        looked = (self._run(50, 8, 8, "schedule"), self.LOOKED)
        self.assertEqual(self._find(pos, [old_push, no_jobs, failed, looked]), 2)
        scan_failed = (self._run(54, 10, 10, "schedule"), [("sonar/find", "success"), ("sonar/pos", "failure")])
        self.assertIsNone(self._find(pos, [scan_failed, looked]))

    def test_a_run_older_than_its_artifact_is_ignored(self):
        self.assertIsNone(self._find([(self._run(2, 8, 9, day=20), self.GREEN)]))

    def test_a_run_past_the_first_page_is_found(self):
        pos = [(self._run(1000 - i, 9, 10), self.UNSELECTED) for i in range(100)] + [(self._run(2, 8, 9), self.GREEN)]
        self.assertEqual(self._find(pos), 2)

    def test_a_green_coverage_job_is_returned_without_an_artifact_so_its_scan_fails(self):
        pos = [(self._run(3, 9, 10), self.GREEN), (self._run(2, 8, 9), self.GREEN)]
        self.assertEqual(self._find(pos, artifacts={2: False}), 3)

    def test_a_newer_run_without_coverage_does_not_hide_older_coverage(self):
        for label, jobs in (("other job red", [("plan", "success"), ("pos/docs", "failure"), ("pos/test", "skipped")]),
                            ("shard red", [("plan", "success"), ("pos/test-shard-2", "failure"), ("pos/test", "skipped")]),
                            ("coverage job red", [("plan", "success"), ("pos/test", "failure")]),
                            ("coverage job cancelled", [("plan", "success"), ("pos/test", "cancelled")]),
                            ("plan red", [("plan", "failure"), ("pos/test", "skipped")]),
                            ("no coverage job", [("plan", "cancelled")])):
            with self.subTest(label):
                self.assertEqual(self._find([(self._run(3, 9, 10), jobs), (self._run(2, 8, 9), self.GREEN)]), 2)

    def test_a_red_coverage_job_that_uploaded_its_artifact_is_scanned(self):
        pos = [(self._run(3, 9, 10), [("plan", "success"), ("pos/test", "failure")]), (self._run(2, 8, 9), self.GREEN)]
        self.assertEqual(self._find(pos, artifacts={3: False}), 3)
        self.assertEqual(self._find(pos, artifacts={3: True}), 2)

    def test_an_api_error_is_not_swallowed(self):
        def api(_path):
            raise subprocess.CalledProcessError(1, "gh")
        with self.assertRaises(subprocess.CalledProcessError):
            FINDER.find(api, "o/r", self.NOW)


if __name__ == "__main__":
    unittest.main()
