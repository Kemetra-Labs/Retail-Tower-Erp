#!/usr/bin/env node
// RT-871: the Backend-Core release guard for the root release workflow
// (.github/workflows/release-backend-core.yml). MR-3: a Backend-Core release requires
// `contracts-compat` for the release SHA. Ported from Kemetra/Backend-Core
// deploy/release-compat-gate.cjs (RT-863, merged as fd95ef8), owner decision MR-3
// (RT-863 comment 13811), option (b) with automatic tightening:
//
//   - RT-1471 Phase 2 (owner decision, option C: no dispatch). The guard stays read-only and
//     starts no workflow. Each required run must also report head_sha == the release SHA
//     (--sha, 40 lowercase hex); a run for another commit, or with no head_sha, refuses. When a
//     required check is missing or still running, the refusal names the one exact-SHA
//     verification that exists (the main-pinned workflow_dispatch of RT-1471 Phase 1) as the way
//     to prove the SHA before re-running the release; it never runs it.
//   - The release SHA's own compat check run must be green, together with the other required
//     checks. Missing, failed, cancelled, skipped, timed out, pending: all refuse.
//   - Provenance (the same binding the POS, Admin Console and Connector releases use): a check
//     run counts only when it is the one GitHub made for an Actions job of a backend-core.yml
//     run on main for this exact SHA (push, schedule or workflow_dispatch, this repository, not a
//     fork). A check run that merely has the right name and the github-actions app slug, which
//     any workflow run holding `checks: write` can create, never counts. That judgement is not
//     re-implemented here: judgeChecks hands every required name, bound to BC_WORKFLOW, to
//     ci-check-gate.cjs (same directory), and keeps only the MR-3 rule on top.
//   - The fleet baseline in the release commit's contracts-compat/pos-supported.yaml must be
//     fresh NOW (FAIL_STALE_FLEET), and not dated in the future.
//   - Until every supported snapshot has a `recorded` replay fixture, envelope/replay is
//     NOT_PROVEN: recorded in the evidence, never blocking. Once every supported snapshot has
//     one, the mode is `release` with no code change.
//
// Differences from the product module, all forced by the monorepo:
//   - paths: the release commit's Backend-Core tree is services/backend-core/ (--source), and
//     contracts-compat's parser comes from --lib (the workflow's own checkout), not __dirname.
//   - the required check names are the root workflow's (bc/fast, ...), passed with --required.
//   - the compat check run is the root job bc/contracts-compat (backend-core.yml, RT-863), and
//     the matrix references snapshots by commits of this repository (re-keyed through
//     tools/history/crosswalk/ after the RT-715 cutover).
//
// Reads only files (check runs, workflow runs, jobs, the release commit's compat files); makes no
// network call and fails closed: anything it cannot read or parse is a refusal. Parsing is never
// re-implemented: contracts-compat's own parseYamlSubset + validateStructure + snapshotId +
// PROVENANCE run in a child node process.
//
// CLI:
//   node .github/release/compat-gate.cjs --checks FILE --runs FILE --jobs FILE --required JSON --sha SHA --repo OWNER/NAME
//     --source DIR --lib DIR [--now ISO]
// --checks, --runs, --jobs: the evidence files ci-check-gate.cjs reads (see its header), for the release SHA.
// --required: JSON array of check names; each must be a job of BC_WORKFLOW.
// --sha: the 40-character release SHA; every required run must report it as head_sha.
// Prints the decision; exit 0 = pass, 1 = refused, 2 = usage error.
"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ciGate = require("./ci-check-gate.cjs");

const COMPAT_CHECK = "bc/contracts-compat";
// The root workflow whose jobs are the required Backend-Core checks (tools/project-graph/graph.yaml).
const BC_WORKFLOW = ".github/workflows/backend-core.yml";
const MAX_CLOCK_SKEW_DAYS = 1 / 24;
const SHA_RE = /^[0-9a-f]{40}$/;
const MATRIX = path.join("contracts-compat", "pos-supported.yaml");
const REPLAY = path.join("contracts-compat", "replay");
const MAX_FILE_BYTES = 1024 * 1024;
// The GitHub API evidence (filter=all check runs, every job of every run) can outgrow the compat-file cap.
const MAX_EVIDENCE_BYTES = 8 * 1024 * 1024;

/** A regular file under the size cap, never through a symlink; null otherwise. */
function readRegular(file, maxBytes = MAX_FILE_BYTES) {
  try {
    const st = fs.lstatSync(file);
    return st.isFile() && st.size <= maxBytes ? fs.readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}

function isRealDir(dir) {
  try {
    return fs.lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The required check runs of the release SHA. MR-3 is judged here; everything else (exact SHA,
 * provenance from a backend-core.yml run on main, the Actions job behind each check run, newest run
 * decides, completed success) is ci-check-gate.cjs's judgeChecks, with every name bound to BC_WORKFLOW.
 * @returns {{ problems: string[], notes: string[], needsProof: boolean }} needsProof: some required
 *   check is missing or still running and nothing else blocks, so a full exact-SHA run could settle it.
 */
function judgeChecks({ checks, runs, jobs, required, sha, repo }) {
  if (!Array.isArray(required) || required.length === 0 || !required.every((n) => typeof n === "string" && n !== "")) {
    return { problems: ["no required checks configured"], notes: [], needsProof: false };
  }
  const own = required.includes(COMPAT_CHECK) ? [] : [`required checks do not include ${COMPAT_CHECK} (MR-3)`];
  const result = ciGate.judgeChecks({ checks, runs, jobs, required: required.map((name) => ({ name, workflow: BC_WORKFLOW })), sha, repo });
  return { problems: [...own, ...result.problems], notes: result.notes, needsProof: result.needsProof && own.length === 0 };
}

/** replay/<dir>/*.yaml texts by directory name; a dir maps to null when anything in it is unreadable. */
function readFixtures(sourceDir) {
  const root = path.join(sourceDir, REPLAY);
  const out = {};
  if (!fs.existsSync(root)) return out;
  for (const id of fs.readdirSync(root)) {
    const dir = path.join(root, id);
    if (!isRealDir(dir)) {
      out[id] = null;
      continue;
    }
    const texts = fs.readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort().map((f) => readRegular(path.join(dir, f)));
    out[id] = texts.includes(null) ? null : texts;
  }
  return out;
}

// Runs in a child node process (ESM). Input on stdin: { matrix, fixtures }; output on stdout.
const PARSE_SCRIPT = `
import { readFileSync } from "node:fs";
const [ev, ys, rp] = await Promise.all([import(process.env.COMPAT_EVALUATE), import(process.env.COMPAT_YAML), import(process.env.COMPAT_REPLAY)]);
const input = JSON.parse(readFileSync(0, "utf8"));
const out = { freshnessDays: ev.FRESHNESS_DAYS, provenance: {} };
try {
  const m = ys.parseYamlSubset(input.matrix);
  const problems = ev.validateStructure(m);
  if (problems.length > 0) out.error = "invalid matrix: " + problems.join("; ");
  else Object.assign(out, { capturedAt: m.fleet_baseline.captured_at, ids: m.supported.map(ev.snapshotId) });
} catch (e) {
  out.error = e.message;
}
for (const [id, texts] of Object.entries(input.fixtures)) {
  try {
    const values = texts === null ? null : texts.map((t) => ys.parseYamlSubset(t).provenance);
    // a provenance contracts-compat does not know is unreadable, never "not recorded"
    out.provenance[id] = values && values.every((p) => rp.PROVENANCE.includes(p)) ? values : null;
  } catch {
    out.provenance[id] = null;
  }
}
process.stdout.write(JSON.stringify(out));
`;

/** Parse with contracts-compat's own code. Throws when it cannot run or answer. */
function parseWithCompatLib(libDir, matrix, fixtures) {
  for (const f of ["evaluate.mjs", "yaml-subset.mjs", "replay.mjs"]) {
    if (readRegular(path.join(libDir, f)) === null) throw new Error(`contracts-compat parser ${path.join(libDir, f)} is missing`);
  }
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", PARSE_SCRIPT], {
    input: JSON.stringify({ matrix, fixtures }),
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      PATH: process.env.PATH ?? "",
      COMPAT_EVALUATE: pathToFileURL(path.resolve(libDir, "evaluate.mjs")).href,
      COMPAT_YAML: pathToFileURL(path.resolve(libDir, "yaml-subset.mjs")).href,
      COMPAT_REPLAY: pathToFileURL(path.resolve(libDir, "replay.mjs")).href,
    },
  });
  if (res.status !== 0) throw new Error(`contracts-compat parser did not run (${(res.stderr || String(res.error ?? "")).trim().split("\n")[0]})`);
  const out = JSON.parse(res.stdout);
  if (!Number.isFinite(out.freshnessDays)) throw new Error("contracts-compat parser returned no FRESHNESS_DAYS");
  return out;
}

function freshnessProblem(stamp, now, freshnessDays) {
  const ageDays = (now.getTime() - Date.parse(stamp)) / 86_400_000;
  if (Number.isNaN(ageDays)) return `fleet_baseline.captured_at is not a date (${stamp})`;
  if (ageDays < -MAX_CLOCK_SKEW_DAYS) return `fleet_baseline.captured_at is in the future (${stamp})`;
  if (ageDays <= freshnessDays) return null;
  return `FAIL_STALE_FLEET: fleet_baseline.captured_at is ${ageDays.toFixed(1)} days old (limit ${freshnessDays}); refresh the fleet baseline on RT-713 before releasing`;
}

/**
 * Judge the compat files of the release commit.
 * @returns { mode: 'release'|'pr+fleet'|null, problems: string[], notes: string[] }
 */
function evaluateCompat(sourceDir, libDir, now = new Date()) {
  const refuse = (why) => ({ mode: null, problems: [`POS compat gate (${COMPAT_CHECK}): ${why}`], notes: [] });
  for (const dir of ["contracts-compat", REPLAY]) {
    if (fs.existsSync(path.join(sourceDir, dir)) && !isRealDir(path.join(sourceDir, dir))) {
      return refuse(`${dir} in the release commit is not a real directory`);
    }
  }
  const text = readRegular(path.join(sourceDir, MATRIX));
  if (text === null) return refuse(`${MATRIX} is missing or unreadable in the release commit`);
  let parsed;
  try {
    parsed = parseWithCompatLib(libDir, text, readFixtures(sourceDir));
  } catch (err) {
    return refuse(err.message);
  }
  if (parsed.error) return refuse(`cannot read ${MATRIX}: ${parsed.error}`);
  const { capturedAt: stamp, ids } = parsed;
  const problems = [];
  const stale = freshnessProblem(stamp, now, parsed.freshnessDays);
  if (stale) problems.push(`POS compat gate: ${stale}`);
  const unrecorded = [];
  for (const id of ids) {
    const provenance = Object.hasOwn(parsed.provenance, id) ? parsed.provenance[id] : [];
    if (provenance === null) return refuse(`replay fixtures for ${id} are unreadable`);
    if (!provenance.includes("recorded")) unrecorded.push(id);
  }
  // Release mode only once every supported snapshot (at least one) has a recorded fixture.
  const mode = ids.length > 0 && unrecorded.length === 0 ? "release" : "pr+fleet";
  const notes = [];
  if (mode === "release") {
    notes.push(`POS compat: --mode release semantics (a recorded replay fixture for each of ${ids.length} supported snapshot(s))`);
  } else {
    const which = ids.length === 0 ? "no supported snapshot" : `no recorded replay fixture for ${unrecorded.join(", ")}`;
    notes.push(
      `POS compat: PR-mode result + fresh fleet (RT-863 option b); release-mode envelope/replay NOT_PROVEN (${which}); not blocking until every supported snapshot has a recorded fixture`,
    );
  }
  notes.push(`POS compat: fleet baseline captured ${stamp}`);
  return { mode, problems, notes };
}

/** Both halves: the check runs and the release commit's compat files. */
function evaluateGuard({ checks, runs, jobs, sha, repo, required, sourceDir, libDir, now = new Date() }) {
  const judged = judgeChecks({ checks, runs, jobs, required, sha, repo });
  const compat = evaluateCompat(sourceDir, libDir, now);
  const problems = [...judged.problems, ...compat.problems];
  const notes = [...judged.notes, ...compat.notes];
  if (judged.needsProof && SHA_RE.test(sha)) notes.push(proofHint(sha));
  return { verdict: problems.length ? "REFUSED" : "PASS", mode: compat.mode, problems, notes };
}

/** RT-1471 Phase 2 (option C): the only exact-SHA proof there is. The guard prints it and runs nothing. */
function proofHint(sha) {
  return (
    `To prove ${sha}: while it is still the tip of main, run \`gh workflow run backend-core.yml --ref main -f expected_sha=${sha}\` ` +
    "(RT-1471 Phase 1, owner-authorized), wait for it to pass, then re-run this release. If main has moved, cut the release " +
    "from a commit that a nightly or a manual full run has already proven. The guard dispatches nothing."
  );
}

/** An evidence file as JSON; null when it is missing, not a regular file, too large or not JSON. */
function readEvidence(file) {
  try {
    return JSON.parse(readRegular(file, MAX_EVIDENCE_BYTES) ?? "null");
  } catch {
    return null;
  }
}

function main(argv) {
  const get = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const flags = ["--checks", "--runs", "--jobs", "--required", "--source", "--lib", "--sha", "--repo"];
  const [checksFile, runsFile, jobsFile, requiredJson, source, lib, sha, repo] = flags.map(get);
  const now = get("--now") ? new Date(get("--now")) : new Date();
  if (!checksFile || !runsFile || !jobsFile || !requiredJson || !source || !lib || !sha || !repo || Number.isNaN(now.getTime()) || argv.length % 2 !== 0) {
    console.error("usage: compat-gate.cjs --checks FILE --runs FILE --jobs FILE --required JSON --sha SHA --repo OWNER/NAME --source DIR --lib DIR [--now ISO]");
    return 2;
  }
  let required = null;
  try {
    required = JSON.parse(requiredJson);
  } catch {
    required = null;
  }
  const evidence = { checks: readEvidence(checksFile), runs: readEvidence(runsFile), jobs: readEvidence(jobsFile) };
  const result = evaluateGuard({ ...evidence, sha, repo, required, sourceDir: source, libDir: lib, now });
  result.notes.forEach((n) => console.log(n));
  result.problems.forEach((p) => console.log(`::error::${p}`));
  console.log(`POS compat gate: ${result.verdict} (mode ${result.mode ?? "unknown"})`);
  return result.problems.length ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { SHA_RE, proofHint, COMPAT_CHECK, BC_WORKFLOW, MAX_CLOCK_SKEW_DAYS, judgeChecks, evaluateCompat, evaluateGuard, main };
