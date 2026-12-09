// RT-871: spec for .github/release/compat-gate.cjs (the Backend-Core release guard).
// Run: node --test .github/release/
// contracts-compat's parser is replaced by a stub lib (JSON in, same exported names), so the
// spec covers the guard's decisions, not the product parser. Set COMPAT_GATE_REAL_LIB and
// COMPAT_GATE_REAL_SOURCE to also run the gate against a real Backend-Core tree.
// The check-run evidence has the shape ci-check-gate.cjs reads (check runs, workflow runs, jobs):
// the provenance rules themselves are specified in ci-check-gate.test.cjs; this spec pins that the
// Backend-Core guard applies them, bound to backend-core.yml.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const gate = require("./compat-gate.cjs");

const NOW = new Date("2026-10-25T12:00:00Z");
const REQUIRED = ["bc/fast", "bc/db-integration", "bc/db-package", gate.COMPAT_CHECK];
const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const REPO = "Kemetra-Labs/Retail-Tower-Erp";
const BC_WF = ".github/workflows/backend-core.yml";

const STUB_LIB = {
  "evaluate.mjs": `export const FRESHNESS_DAYS = 7;
export function validateStructure(m) {
  const p = [];
  if (!m || typeof m !== "object") return ["not a mapping"];
  if (!m.fleet_baseline || typeof m.fleet_baseline.captured_at !== "string") p.push("fleet_baseline.captured_at missing");
  if (!Array.isArray(m.supported)) p.push("supported missing");
  return p;
}
export function snapshotId(s) { return s.pin; }
`,
  "yaml-subset.mjs": "export function parseYamlSubset(t) { return JSON.parse(t); }\n",
  "replay.mjs": 'export const PROVENANCE = ["synthetic", "recorded"];\n',
};

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rt871-gate-"));
}

function stubLib() {
  const dir = tmpdir();
  for (const [f, text] of Object.entries(STUB_LIB)) fs.writeFileSync(path.join(dir, f), text);
  return dir;
}

/** A Backend-Core tree with contracts-compat/: matrix object, fixtures {id: [provenance, ...]}. */
function source({ capturedAt = "2026-10-24T00:00:00Z", supported = ["pos-a", "pos-b"], fixtures = {}, matrixText } = {}) {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, "contracts-compat", "replay"), { recursive: true });
  const matrix = { fleet_baseline: { captured_at: capturedAt }, supported: supported.map((pin) => ({ pin })) };
  fs.writeFileSync(path.join(dir, "contracts-compat", "pos-supported.yaml"), matrixText ?? JSON.stringify(matrix));
  for (const [id, provs] of Object.entries(fixtures)) {
    fs.mkdirSync(path.join(dir, "contracts-compat", "replay", id));
    provs.forEach((p, i) => fs.writeFileSync(path.join(dir, "contracts-compat", "replay", id, `f${i}.yaml`), JSON.stringify({ provenance: p })));
  }
  return dir;
}

let nextJob = 7000;

/** A check run as the workflow's jq projects it: an Actions job of workflow run `runId`. */
function check(name, runId = 100, overrides = {}) {
  const id = nextJob++;
  const base = { id, name, status: "completed", conclusion: "success", slug: "github-actions", started_at: "2026-10-25T10:00:00Z", head_sha: SHA };
  const c = { ...base, details_url: `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`, ...overrides };
  // conclusion null means still running, unless the case says otherwise
  if (overrides.conclusion === null && !("status" in overrides)) c.status = "in_progress";
  return c;
}

/** A workflow run record (`actions/runs?head_sha=`): backend-core.yml, push, main, this repository. */
function run(id, overrides = {}) {
  return { id, path: BC_WF, event: "push", head_branch: "main", head_sha: SHA, repository: REPO, head_repository: REPO, ...overrides };
}

/** The Actions jobs GitHub reports for the given check runs. */
function jobsFor(checks) {
  return checks
    .filter((c) => c && typeof c === "object" && typeof c.details_url === "string")
    .map((c) => {
      const m = /\/actions\/runs\/(\d+)\/job\/(\d+)$/.exec(c.details_url);
      return m
        ? { id: Number(m[2]), run_id: Number(m[1]), name: c.name, status: c.status, conclusion: c.conclusion, head_sha: c.head_sha,
            check_run_url: `https://api.github.com/repos/${REPO}/check-runs/${c.id}` }
        : null;
    })
    .filter(Boolean);
}

/** The four required checks, green, from one backend-core.yml push run; overrides per name. */
function checks(overrides = {}) {
  return REQUIRED.map((name) => check(name, 100, overrides[name] ?? {}));
}

/** Full evidence for a list of check runs: run 100 (plus any extra runs) and the jobs behind the checks. */
function evidence(list, { runs = [run(100)], jobs } = {}) {
  return { checks: list, runs, jobs: jobs ?? jobsFor(list) };
}

function judge(list, opts = {}, required = REQUIRED, sha = SHA) {
  return gate.judgeChecks({ ...evidence(list, opts), required, sha, repo: REPO });
}

function guard(list, opts = {}, extra = {}) {
  return gate.evaluateGuard({ ...evidence(list, opts), sha: SHA, repo: REPO, required: REQUIRED, sourceDir: source(), libDir: lib, now: NOW, ...extra });
}

const text = (r) => r.problems.join("\n");
const lib = stubLib();

test("passes: all checks green from a backend-core.yml push run on main, fresh fleet, replay NOT_PROVEN recorded but not blocking", () => {
  const r = guard(checks());
  assert.equal(r.verdict, "PASS", text(r));
  assert.equal(r.mode, "pr+fleet");
  assert.match(r.notes.join("\n"), /NOT_PROVEN \(no recorded replay fixture for pos-a, pos-b\)/);
});

test("the required checks are bound to the root backend-core.yml workflow", () => {
  assert.equal(gate.BC_WORKFLOW, BC_WF);
});

for (const conclusion of ["failure", "cancelled", "skipped", "timed_out", "neutral", null]) {
  test(`refuses: compat check run is ${conclusion ?? "still running"}`, () => {
    const r = guard(checks({ [gate.COMPAT_CHECK]: { conclusion } }));
    assert.equal(r.verdict, "REFUSED");
    assert.ok(r.problems.some((p) => p.includes(`'${gate.COMPAT_CHECK}' is '${conclusion ?? "pending"}'`)), text(r));
  });
}

test("refuses: compat check run missing", () => {
  const r = guard(checks().filter((x) => x.name !== gate.COMPAT_CHECK));
  assert.equal(r.verdict, "REFUSED");
  assert.ok(r.problems.some((p) => p.includes(`'${gate.COMPAT_CHECK}' is 'missing'`)));
});

test("refuses: compat run green but from another app (not github-actions)", () => {
  const r = judge(checks({ [gate.COMPAT_CHECK]: { slug: "some-bot" } }));
  assert.ok(r.problems.some((p) => p.includes("'missing'")), text(r));
});

test("refuses: an older green run does not mask a newer red one", () => {
  const all = [...checks(), check(gate.COMPAT_CHECK, 101, { conclusion: "failure", started_at: "2026-10-25T11:00:00Z" })];
  const r = judge(all, { runs: [run(100), run(101, { event: "schedule" })] });
  assert.ok(r.problems.some((p) => p.includes("'failure'")), text(r));
});

test("passes check half: a newer green re-run supersedes an older red one", () => {
  const all = [check(gate.COMPAT_CHECK, 99, { conclusion: "failure", started_at: "2026-10-25T09:00:00Z" }), ...checks()];
  assert.deepEqual(judge(all, { runs: [run(99), run(100)] }).problems, []);
});

test("refuses: required list without the compat check (MR-3)", () => {
  const r = judge(checks(), {}, ["bc/fast"]);
  assert.ok(r.problems.some((p) => p.includes("do not include")));
});

test("refuses: another required check red", () => {
  const r = judge(checks({ "bc/db-package": { conclusion: "failure" } }));
  assert.ok(r.problems.some((p) => p.includes("'bc/db-package' is 'failure'")));
});

test("refuses: unreadable check runs, workflow runs or jobs, or an empty or malformed required list", () => {
  assert.ok(gate.judgeChecks({ checks: null, runs: [run(100)], jobs: [], required: REQUIRED, sha: SHA, repo: REPO }).problems.length > 0);
  assert.ok(gate.judgeChecks({ checks: checks(), runs: null, jobs: [], required: REQUIRED, sha: SHA, repo: REPO }).problems.length > 0);
  assert.ok(gate.judgeChecks({ checks: checks(), runs: [run(100)], jobs: null, required: REQUIRED, sha: SHA, repo: REPO }).problems.length > 0);
  for (const required of [[], null, "bc/fast", [""], [{ name: "bc/fast" }]]) {
    assert.ok(judge(checks(), {}, required).problems.length > 0, JSON.stringify(required));
  }
});

// Provenance (the RT-1471 binding the other three products already have): a check run with the right name, app
// slug and SHA, green and newer, still counts only if it is a job of a backend-core.yml run on main for this SHA.
const SPOOF_RUNS = {
  "another workflow file (a pos.yml run)": run(200, { path: ".github/workflows/pos.yml" }),
  "an attacker's workflow file": run(200, { path: ".github/workflows/evil.yml" }),
  "a run on a branch other than main": run(200, { head_branch: "claude/spoof" }),
  "a pull_request run": run(200, { event: "pull_request", head_branch: "feature" }),
  "a pull_request_target run": run(200, { event: "pull_request_target" }),
  "a workflow_run run": run(200, { event: "workflow_run" }),
  "a fork run": run(200, { head_repository: "attacker/Retail-Tower-Erp" }),
  "a run of another SHA": run(200, { head_sha: OTHER_SHA }),
};

for (const [label, spoofRun] of Object.entries(SPOOF_RUNS)) {
  test(`refuses a green, newer bc/fast check run from ${label}, over a failed genuine run`, () => {
    const genuine = checks({ "bc/fast": { conclusion: "failure" } });
    const spoof = check("bc/fast", 200, { started_at: "2026-10-25T11:00:00Z" });
    const r = guard([...genuine, spoof], { runs: [run(100), spoofRun] });
    assert.equal(r.verdict, "REFUSED");
    assert.match(text(r), /check 'bc\/fast' is not from a trusted \.github\/workflows\/backend-core\.yml run/);
  });

  test(`refuses a green bc/contracts-compat check run from ${label} even when no genuine run exists`, () => {
    const list = [...checks().filter((c) => c.name !== gate.COMPAT_CHECK), check(gate.COMPAT_CHECK, 200, { started_at: "2026-10-25T11:00:00Z" })];
    const r = guard(list, { runs: [run(100), spoofRun] });
    assert.equal(r.verdict, "REFUSED");
    assert.match(text(r), /bc\/contracts-compat/);
    assert.doesNotMatch(r.notes.join("\n"), /expected_sha=/, "an untrusted run blocks: a dispatch cannot clear it");
  });
}

test("refuses a check run created through the Checks API: right name, slug, SHA, newer, but not an Actions job", () => {
  const genuine = checks({ "bc/fast": { conclusion: "failure" } });
  // details_url copied from the genuine job; its own id differs, and GitHub's job list has no job for it
  const forged = check("bc/fast", 100, { started_at: "2026-10-25T11:00:00Z" });
  forged.details_url = genuine[0].details_url;
  const r = judge([...genuine, forged], { jobs: jobsFor(genuine) });
  assert.match(text(r), /bc\/fast.*its id/);
  const own = check("bc/fast", 100, { started_at: "2026-10-25T11:00:00Z" }); // names itself as a job of the trusted run
  assert.match(text(judge([...genuine, own], { jobs: jobsFor(genuine) })), /bc\/fast.*job/);
});

test("refuses a check run with no details_url or one that names no workflow run of this repository", () => {
  for (const url of [undefined, "", "https://example.com/x", `https://github.com/other/repo/actions/runs/100/job/1`]) {
    const list = checks();
    const jobs = jobsFor(list);
    if (url === undefined) delete list[0].details_url;
    else list[0].details_url = url;
    const r = judge(list, { jobs });
    assert.match(text(r), /check 'bc\/fast' is not from a trusted/, String(url));
    assert.equal(r.problems.filter((p) => !p.includes("'bc/fast'")).length, 0, String(url));
  }
});

test("accepts the trusted full-run events on main: push, the nightly schedule and the manual exact-SHA dispatch", () => {
  for (const event of ["push", "schedule", "workflow_dispatch"]) {
    assert.deepEqual(judge(checks(), { runs: [run(100, { event })] }).problems, [], event);
  }
});

test("a manual exact-SHA proof (workflow_dispatch on main) supersedes an older red push run", () => {
  const list = [...checks({ "bc/fast": { conclusion: "failure", started_at: "2026-10-25T09:00:00Z" } }), check("bc/fast", 101, { started_at: "2026-10-25T12:00:00Z" })];
  assert.deepEqual(judge(list, { runs: [run(100), run(101, { event: "workflow_dispatch" })] }).problems, []);
});

test("CLI: exit 1 and REFUSED on a missing compat run, exit 0 on a full pass, exit 2 on bad usage", () => {
  const refused = cli(evidence(checks().filter((x) => x.name !== gate.COMPAT_CHECK)));
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /POS compat gate: REFUSED/);
  const passed = cli(evidence(checks()));
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /POS compat gate: PASS \(mode pr\+fleet\)/);
  assert.equal(spawnSync(process.execPath, [path.join(__dirname, "compat-gate.cjs"), "--checks"], { encoding: "utf8" }).status, 2);
});

test("CLI: refuses a spoofed check run from another workflow, passes the genuine one", () => {
  const spoof = check("bc/fast", 200, { started_at: "2026-10-25T11:00:00Z" });
  const r = cli(evidence([...checks({ "bc/fast": { conclusion: "failure" } }), spoof], { runs: [run(100), run(200, { path: ".github/workflows/evil.yml" })] }));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /::error::check 'bc\/fast' is not from a trusted \.github\/workflows\/backend-core\.yml run/);
  assert.equal(cli(evidence(checks())).status, 0);
});

test("CLI: exit 2 when --runs, --jobs or --repo is missing; exit 1 when an evidence file is unreadable", () => {
  for (const drop of ["--runs", "--jobs", "--repo"]) assert.equal(cli(evidence(checks()), { drop }).status, 2, drop);
  for (const bad of ["--checks", "--runs", "--jobs"]) assert.equal(cli(evidence(checks()), { garble: bad }).status, 1, bad);
});

test("refuses: a check run that reports another head SHA (wrong-SHA, fail closed)", () => {
  const r = judge(checks({ "bc/fast": { head_sha: OTHER_SHA } }));
  assert.ok(r.problems.some((p) => p.includes("'bc/fast'") && p.includes("not the release SHA")), text(r));
});

test("refuses: a required check run with no head_sha at all", () => {
  const list = checks();
  const jobs = jobsFor(list);
  delete list[0].head_sha;
  const r = judge(list, { jobs });
  assert.ok(r.problems.some((p) => p.includes("'bc/fast'") && p.includes("not the release SHA")), text(r));
});

test("refuses: a wrong-SHA run is never read as the release SHA's green result", () => {
  const r = judge(checks({ "bc/fast": { head_sha: OTHER_SHA, conclusion: "success" } }));
  assert.ok(r.problems.length > 0);
});

test("a run of an unrelated check name on another SHA is ignored", () => {
  const all = [...checks(), check("gate/anything", 100, { conclusion: "failure", started_at: "2026-10-25T11:00:00Z", head_sha: OTHER_SHA })];
  assert.deepEqual(judge(all).problems, []);
});

for (const bad of [undefined, "", "main", "A".repeat(40), "a".repeat(39)]) {
  test(`refuses: release SHA ${JSON.stringify(bad)} is not 40 lowercase hex`, () => {
    const r = gate.judgeChecks({ ...evidence(checks()), required: REQUIRED, sha: bad, repo: REPO });
    assert.ok(r.problems.some((p) => p.includes("release SHA")), text(r));
  });
}

test("refuses: a check run list that is not an array of objects", () => {
  assert.ok(gate.judgeChecks({ checks: { check_runs: [] }, runs: [run(100)], jobs: [], required: REQUIRED, sha: SHA, repo: REPO }).problems.length > 0);
  assert.ok(judge([null, 3, "x"]).problems.length > 0);
});

test("missing or pending checks: the refusal names the exact-SHA dispatch and dispatches nothing", () => {
  const r = guard(checks().filter((x) => x.name !== "bc/fast"));
  assert.equal(r.verdict, "REFUSED");
  const notes = r.notes.join("\n");
  assert.ok(notes.includes(`gh workflow run backend-core.yml --ref main -f expected_sha=${SHA}`), notes);
  assert.match(notes, /guard dispatches nothing/);
  assert.equal((notes.match(/gh workflow run /g) ?? []).length, 1, "one hint, not one per module");
  const pending = guard(checks({ "bc/db-package": { conclusion: null } }));
  assert.match(pending.notes.join("\n"), /expected_sha=/);
});

test("red checks: no dispatch hint (a dispatch is not a way past a failed suite)", () => {
  const r = guard(checks({ "bc/fast": { conclusion: "failure" } }));
  assert.equal(r.verdict, "REFUSED");
  assert.doesNotMatch(r.notes.join("\n"), /expected_sha=/);
});

test("a passing guard prints no dispatch hint", () => {
  const r = guard(checks());
  assert.equal(r.verdict, "PASS");
  assert.doesNotMatch(r.notes.join("\n"), /expected_sha=/);
});

test("CLI: exit 2 without --sha, exit 1 on a wrong-SHA run", () => {
  assert.equal(cli(evidence(checks({ "bc/fast": { head_sha: OTHER_SHA } })), { drop: "--sha" }).status, 2);
  assert.equal(cli(evidence(checks({ "bc/fast": { head_sha: OTHER_SHA } }))).status, 1);
});

test("refuses: two runs of one check with the same started_at, whatever the API order (tie fails closed)", () => {
  const green = check("bc/fast", 100, { started_at: "2026-10-25T10:00:00Z" });
  const red = check("bc/fast", 101, { conclusion: "failure", started_at: "2026-10-25T10:00:00Z" });
  for (const order of [[green, red], [red, green]]) {
    const r = judge([...checks().filter((x) => x.name !== "bc/fast"), ...order], { runs: [run(100), run(101, { event: "schedule" })] });
    assert.ok(r.problems.some((p) => p.includes("'bc/fast' is 'failure'")), text(r));
  }
});

test("refuses: a run with no started_at is the newest, so a pending re-run is not masked by an older green", () => {
  const rerun = check("bc/fast", 101, { conclusion: null, status: "queued", started_at: null });
  const r = judge([...checks(), rerun], { runs: [run(100), run(101, { event: "schedule" })] });
  assert.ok(r.problems.some((p) => p.includes("'bc/fast' is 'pending'")), text(r));
});

test("refuses: a correct green run does not mask a foreign-SHA run of the same check", () => {
  const all = [...checks(), check("bc/fast", 100, { started_at: "2026-10-25T11:00:00Z", head_sha: OTHER_SHA })];
  const r = judge(all);
  assert.ok(r.problems.some((p) => p.includes("not the release SHA")));
});

test("an untrusted-app run with a wrong head_sha is ignored", () => {
  const trusted = checks();
  const all = [...trusted, check("bc/fast", 100, { conclusion: "failure", slug: "some-bot", started_at: "2026-10-25T11:00:00Z", head_sha: OTHER_SHA })];
  assert.deepEqual(judge(all, { jobs: jobsFor(trusted) }).problems, []);
});

test("a release SHA with a trailing newline or 41 characters is refused", () => {
  assert.ok(judge(checks(), {}, REQUIRED, `${SHA}\n`).problems.some((p) => p.includes("release SHA")));
  assert.ok(judge(checks(), {}, REQUIRED, `${SHA}a`).problems.some((p) => p.includes("release SHA")));
});

test("mixed null and non-object entries do not crash and do not mask a missing check", () => {
  const r = judge([null, 3, "x", ...checks().filter((x) => x.name !== "bc/fast")]);
  assert.ok(r.problems.some((p) => p.includes("'bc/fast' is 'missing'")));
});

test("no dispatch hint when a missing check sits beside a red one (a dispatch cannot clear the red)", () => {
  const r = guard(checks({ "bc/db-package": { conclusion: "failure" } }).filter((x) => x.name !== "bc/fast"));
  assert.equal(r.verdict, "REFUSED");
  assert.doesNotMatch(r.notes.join("\n"), /expected_sha=/);
});

test("no dispatch hint when the only cause is a foreign head SHA, and none for an invalid SHA", () => {
  const foreign = guard(checks({ "bc/fast": { head_sha: OTHER_SHA } }));
  assert.equal(foreign.verdict, "REFUSED");
  assert.doesNotMatch(foreign.notes.join("\n"), /expected_sha=/);
  const bad = guard(checks().filter((x) => x.name !== "bc/fast"), {}, { sha: "main" });
  assert.equal(bad.verdict, "REFUSED");
  assert.doesNotMatch(bad.notes.join("\n"), /expected_sha=/);
});

test("CLI: --sha with an empty value or followed by another flag is a usage error", () => {
  assert.equal(cli(evidence(checks()), { sha: "" }).status, 2);
  assert.equal(cli(evidence(checks()), { sha: "--now", tail: [NOW.toISOString()] }).status, 2);
});

/** Runs the CLI on the evidence; `drop` removes a flag, `garble` writes that evidence file as non-JSON. */
function cli(ev, { drop, garble, sha = SHA, tail = ["--now", NOW.toISOString()] } = {}) {
  const dir = tmpdir();
  const file = (flag, value) => {
    const f = path.join(dir, `${flag.slice(2)}.json`);
    fs.writeFileSync(f, flag === garble ? "{not json" : JSON.stringify(value));
    return f;
  };
  const pairs = [
    ["--checks", file("--checks", ev.checks)],
    ["--runs", file("--runs", ev.runs)],
    ["--jobs", file("--jobs", ev.jobs)],
    ["--required", JSON.stringify(REQUIRED)],
    ["--sha", sha],
    ["--repo", REPO],
    ["--source", source()],
    ["--lib", lib],
  ].filter(([flag]) => flag !== drop);
  const args = [...pairs.flat(), ...tail];
  return spawnSync(process.execPath, [path.join(__dirname, "compat-gate.cjs"), ...args], { encoding: "utf8" });
}

test("refuses: contracts-compat/ absent from the release commit (Shadow today)", () => {
  const r = guard(checks(), {}, { sourceDir: tmpdir() });
  assert.equal(r.verdict, "REFUSED");
  assert.ok(r.problems.some((p) => p.includes("pos-supported.yaml is missing")));
});

test("refuses: contracts-compat parser lib absent", () => {
  const r = gate.evaluateCompat(source(), tmpdir(), NOW);
  assert.equal(r.mode, null);
  assert.match(r.problems[0], /parser .* is missing/);
});

test("refuses: stale fleet baseline (FAIL_STALE_FLEET)", () => {
  const r = gate.evaluateCompat(source({ capturedAt: "2026-10-10T00:00:00Z" }), lib, NOW);
  assert.ok(r.problems.some((p) => p.includes("FAIL_STALE_FLEET")));
});

test("refuses: fleet baseline dated in the future", () => {
  const r = gate.evaluateCompat(source({ capturedAt: "2026-10-26T00:00:00Z" }), lib, NOW);
  assert.ok(r.problems.some((p) => p.includes("in the future")));
});

test("refuses: malformed matrix", () => {
  assert.equal(gate.evaluateCompat(source({ matrixText: "{not json" }), lib, NOW).mode, null);
  assert.equal(gate.evaluateCompat(source({ matrixText: "{}" }), lib, NOW).mode, null);
});

test("refuses: unknown fixture provenance is unreadable, not 'not recorded'", () => {
  const r = gate.evaluateCompat(source({ fixtures: { "pos-a": ["guessed"] } }), lib, NOW);
  assert.equal(r.mode, null);
  assert.match(r.problems[0], /unreadable/);
});

test("refuses: matrix reached through a symlink", () => {
  const dir = source();
  const m = path.join(dir, "contracts-compat", "pos-supported.yaml");
  const real = path.join(dir, "real.yaml");
  fs.renameSync(m, real);
  fs.symlinkSync(real, m);
  assert.equal(gate.evaluateCompat(dir, lib, NOW).mode, null);
});

test("switches to release mode once every supported snapshot has a recorded fixture", () => {
  const r = gate.evaluateCompat(source({ fixtures: { "pos-a": ["recorded"], "pos-b": ["synthetic", "recorded"] } }), lib, NOW);
  assert.equal(r.mode, "release");
  assert.deepEqual(r.problems, []);
});

test("real Backend-Core contracts-compat (opt-in)", { skip: !process.env.COMPAT_GATE_REAL_LIB }, () => {
  const r = gate.evaluateCompat(process.env.COMPAT_GATE_REAL_SOURCE, process.env.COMPAT_GATE_REAL_LIB, new Date(process.env.COMPAT_GATE_REAL_NOW ?? Date.now()));
  console.log(JSON.stringify(r));
  assert.ok(r.mode === "pr+fleet" || r.mode === "release" || r.problems.length > 0);
});
