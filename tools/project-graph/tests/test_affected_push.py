"""RT-1471 Phase 3: affected-only CI on a push to main.

A push is classified by its first-parent diff (`parent..sha`) with the same rules as a pull request.
Every uncertainty selects FULL: no parent, a base that is not the first parent, a diff that cannot be read,
an empty diff, and every existing fail-closed rule (unknown path, invalid graph, policy change).
The nightly `schedule` and an owner-pinned `workflow_dispatch` stay FULL.

Offline only: the evaluator in memory, the CLI and the plan action's commit-resolution step in throwaway
git repositories. Nothing is dispatched."""

import datetime
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest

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
FIND_STEP = "Find each product's newest nightly run"
SWITCH_STEP = "Switch to the commit the nightly run tested"
SONAR_PRODUCTS = ["pos", "admin-console", "backend-core", "erpnext-connector"]


class SonarConfigTests(unittest.TestCase):
    """RTV-16 (RT-1471 D7): Sonar scans each product's nightly full run, not each push to main. A nightly
    selects every job, so no product is skipped: a missing run or artifact fails that product's scan."""

    def setUp(self):
        self.wf = yaml.safe_load(SONAR.read_text(encoding="utf-8"))
        self.scan = self.wf["jobs"]["scan"]

    def test_it_runs_once_a_night_after_the_product_nightlies(self):
        on = self.wf.get("on", self.wf.get(True))
        self.assertEqual(sorted(on), ["schedule", "workflow_dispatch"])
        self.assertEqual([e["cron"] for e in on["schedule"]], ["43 6 * * *"])
        self.assertEqual(sorted(self.wf["jobs"]), ["find", "scan"])
        self.assertEqual(self.scan["needs"], "find")

    def test_every_product_is_found_and_scanned(self):
        products = [e["product"] for e in self.scan["strategy"]["matrix"]["include"]]
        self.assertEqual(products, SONAR_PRODUCTS)
        want = sorted(k for p in SONAR_PRODUCTS for k in (p, f"{p}-sha"))
        self.assertEqual(sorted(self.wf["jobs"]["find"]["outputs"]), want)

    def test_each_artifact_is_the_one_its_workflow_uploads(self):
        for entry in self.scan["strategy"]["matrix"]["include"]:
            with self.subTest(entry["product"]):
                self.assertEqual(entry["workflow"], f"{entry['product']}.yml")
                jobs = yaml.safe_load((SONAR.parent / entry["workflow"]).read_text(encoding="utf-8"))["jobs"]
                uploads = [s["with"]["name"] for j in jobs.values() for s in j.get("steps", [])
                           if s.get("uses", "").startswith("actions/upload-artifact@")]
                self.assertEqual(uploads.count(entry["artifact"]), 1)

    def test_no_scan_step_can_be_skipped(self):
        for step in self.scan["steps"]:
            with self.subTest(step=step.get("name")):
                self.assertNotIn("if", step)
                self.assertNotIn("continue-on-error", step)

    def test_the_scan_reads_the_commit_and_run_that_find_chose(self):
        steps = {s["name"]: s for s in self.scan["steps"]}
        self.assertEqual(steps[SWITCH_STEP]["env"], {"HEAD_SHA": "${{ steps.run.outputs.sha }}"})
        self.assertEqual(steps["Download the coverage artifact"]["with"]["run-id"],
                         "${{ steps.run.outputs.run_id }}")
        self.assertIn("-Dsonar.scm.revision=${{ steps.run.outputs.sha }}",
                      steps["SonarQube Cloud scan"]["with"]["args"])

    def test_the_job_runs_no_script_from_the_commit_it_scans(self):
        steps = self.scan["steps"]
        self.assertNotIn("ref", [s for s in steps if s["name"] == "Checkout"][0]["with"])
        names = [s["name"] for s in steps]
        for step in steps[names.index(SWITCH_STEP) + 1:]:
            with self.subTest(step["name"]):
                self.assertNotIn(".github/scripts", step.get("run", ""))
                self.assertFalse(step.get("uses", "").startswith(("./", "$/")))

    @unittest.skipUnless(BASH and shutil.which("git"), "bash and git are required")
    def test_the_switch_takes_a_main_commit_and_refuses_any_other(self):
        script = [s for s in self.scan["steps"] if s["name"] == SWITCH_STEP][0]["run"]
        with tempfile.TemporaryDirectory() as d:
            repo, temp = pathlib.Path(d, "repo"), pathlib.Path(d, "temp")
            (repo / ".github/scripts").mkdir(parents=True)
            temp.mkdir()
            tool = repo / ".github/scripts/tool.py"

            def git(*args):
                ident = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
                return subprocess.run(["git", *ident, *args], cwd=repo, check=True, capture_output=True,
                                      text=True).stdout.strip()

            def commit(text):
                tool.write_text(text, encoding="utf-8")
                git("add", ".github/scripts/tool.py")
                git("commit", "-q", "-m", text)
                return git("rev-parse", "HEAD")

            git("init", "-q", "-b", "main")
            nightly = commit("nightly")
            git("checkout", "-q", "-b", "other")
            foreign = commit("foreign")
            git("checkout", "-q", "main")
            tip = commit("tip")
            for sha, code, at in ((foreign, 1, tip), (nightly, 0, nightly)):
                shutil.rmtree(temp / "sonar-scripts", ignore_errors=True)
                env = {**os.environ, "HEAD_SHA": sha, "RUNNER_TEMP": str(temp)}
                proc = subprocess.run([BASH, "-c", script], cwd=repo, env=env, capture_output=True, text=True)
                self.assertEqual((proc.returncode, git("rev-parse", "HEAD")), (code, at), proc.stderr)
            self.assertEqual((temp / "sonar-scripts/tool.py").read_text(encoding="utf-8"), "tip")

    def test_only_the_presence_check_and_the_scanner_read_the_token(self):
        self.assertNotIn("secrets", json.dumps(self.wf["jobs"]["find"]))
        readers = [s["name"] for s in self.scan["steps"] if "secrets" in json.dumps(s)]
        self.assertEqual(readers, ["Check the project token secret exists", "SonarQube Cloud scan"])


@unittest.skipUnless(BASH and shutil.which("jq"), "bash and jq are required")
class SonarFindStepTests(unittest.TestCase):
    """The `find` step, run for real with a fake `gh` that applies the step's own --jq to canned runs."""

    @classmethod
    def setUpClass(cls):
        find = yaml.safe_load(SONAR.read_text(encoding="utf-8"))["jobs"]["find"]
        cls.script = [s for s in find["steps"] if s.get("name") == FIND_STEP][0]["run"]
        cls.tmp = tempfile.mkdtemp()
        fake = pathlib.Path(cls.tmp, "gh")
        fake.write_text("""#!/bin/bash
[[ " $* " == *" --event schedule "* && " $* " == *" --branch main "* ]] || exit 9
while [ $# -gt 0 ]; do
  case "$1" in --workflow) wf="$2" ;; --jq) filter="$2" ;; esac
  shift
done
# `<workflow>.fail` holds how many calls fail before one succeeds.
left="$(cat "$FAKE_DIR/$wf.fail" 2>/dev/null || echo 0)"
if [ "$left" -gt 0 ]; then echo $((left - 1)) > "$FAKE_DIR/$wf.fail"; exit 1; fi
[ -f "$FAKE_DIR/$wf.json" ] || exit 1
jq -r "$filter" "$FAKE_DIR/$wf.json"
""", encoding="utf-8")
        fake.chmod(0o755)
        sleep = pathlib.Path(cls.tmp, "sleep")  # the retry pause
        sleep.write_text("#!/bin/bash\n", encoding="utf-8")
        sleep.chmod(0o755)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def _run(self, failures=0, **changed):
        """All four products have a good run 1 hour old, except those in `changed` (None = API error). The
        first `failures` calls for each product fail."""
        with tempfile.TemporaryDirectory() as d:
            for n, product in enumerate(SONAR_PRODUCTS):
                runs = changed.get(product.replace("-", "_"), [{}])
                if runs is None:
                    continue
                rows = [{"databaseId": 100 + n, "headSha": str(n) * 40, "status": "completed",
                         "createdAt": _hours_ago(1), **r} for r in runs]
                pathlib.Path(d, f"{product}.yml.json").write_text(json.dumps(rows), encoding="utf-8")
                pathlib.Path(d, f"{product}.yml.fail").write_text(str(failures), encoding="utf-8")
            out = pathlib.Path(d, "out.txt")
            out.write_text("", encoding="utf-8")
            env = {"PATH": f"{self.tmp}{os.pathsep}{os.environ['PATH']}", "GITHUB_OUTPUT": str(out),
                   "GH_TOKEN": "x", "REPO": "o/r", "FAKE_DIR": d}
            proc = subprocess.run([BASH, "-c", self.script], env=env, capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            return dict(line.split("=", 1) for line in out.read_text(encoding="utf-8").splitlines()), proc.stdout

    def test_each_product_gets_its_own_run_and_commit(self):
        got, log = self._run()
        want = {}
        for n, product in enumerate(SONAR_PRODUCTS):
            want[product], want[f"{product}-sha"] = str(100 + n), str(n) * 40
        self.assertEqual(got, want)
        self.assertNotIn("::error::", log)

    def test_a_passing_api_error_is_retried(self):
        got, log = self._run(failures=2)
        self.assertEqual(len(got), 2 * len(SONAR_PRODUCTS))
        self.assertNotIn("::error::", log)
        self.assertEqual(self._run(failures=3)[0], {})

    def test_a_product_without_a_usable_nightly_gets_no_output_and_the_others_still_do(self):
        for label, runs in (("no run at all", []), ("still running", [{"status": "in_progress"}]),
                            ("too old", [{"createdAt": _hours_ago(25)}]), ("API error", None)):
            with self.subTest(label):
                got, log = self._run(admin_console=runs)
                self.assertEqual(sorted(got), sorted(k for p in SONAR_PRODUCTS if p != "admin-console"
                                                     for k in (p, f"{p}-sha")))
                self.assertEqual(log.count("::error::"), 1)
                self.assertIn("admin-console.yml", log)


def _hours_ago(hours):
    at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours)
    return at.strftime("%Y-%m-%dT%H:%M:%SZ")


if __name__ == "__main__":
    unittest.main()
