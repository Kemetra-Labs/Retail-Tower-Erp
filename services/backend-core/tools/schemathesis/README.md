# API fuzz (Schemathesis)

The `bc/schemathesis` job in the monorepo's root `.github/workflows/backend-core.yml` runs
[Schemathesis](https://github.com/schemathesis/schemathesis) against an
ephemeral Backend-Core stack on pull requests. It generates boundary and
edge-case inputs from the OpenAPI contracts and sends them to the real API, with
a real Postgres behind it.

The project graph (`tools/project-graph/graph.yaml`) selects it for pull requests that change
Backend-Core inputs. The root `.github/workflows/api-fuzz-nightly.yml` runs the same steps nightly
on `main`, whatever changed.

It was adopted after the RT-38 PoC, which found the int4 `version` overflow 5xx
that the fixture-based tests missed, and the RT-59 noise measurement. The
decision was a 5xx gate plus report-only contract checks.

## What runs

| Step | Check | Where | Effect |
| --- | --- | --- | --- |
| Gate | `not_a_server_error` | PR shards and nightly | **Fails the PR** on any 5xx not listed in `5xx-baseline.json` |
| Report | `positive_data_acceptance` | nightly only (RT-1467) | Findings **never fail a run.** Lists requests the contract allows but the server rejects, in the job summary, except those in `report-baseline.json` |

The PR shards run the gate only since RT-1467 (CI-03): the report never gated a PR and took about
a third of each shard's time.

Either step **fails if Schemathesis could not run** a contract file (schema
load, network or tool error), so a broken check never looks green.

Surface: every `cookieAuth` operation in `packages/contracts/openapi/`. `ops.py`
builds the list from the contracts, so new operations are covered automatically.

- Operations whose `403` response says the caller "is not a platform admin"
  (`@PlatformAdminOnly`: tenant create/delete, outbox dead letters) run with a
  **platform-admin session**; everything else runs with the **tenant owner**.
- Skipped: `signOut` and `refreshSession` (they would end the test session) and
  operations marked `x-runtime-status: contract-only` (no route is shipped).

### Operator-envelope surface (RT-612, phase 1, non-gating)

`run.sh operator` runs `not_a_server_error` on every shipped operation that
accepts the `operatorAuthorization` envelope (POS sales, sale-history and shift
routes: `recordVoid`, `recordReturn`, `recordRefund`, `recordCreditSaleReversal`,
`captureSale`, `openShift`, ...). `stack-up.sh` inserts a store-bound test device
and a `pos_operator` `auth_tokens` row bound to the seeded owner (the rows
operator sign-in would write; the identity provider is a dummy here) and writes
the raw envelope to `$FUZZ_OUT/envelope-operator`.

Phase 1 is **non-gating**: findings go to the job summary and
`operator-5xx-baseline.json` (empty), and never fail the step; a run that could
not execute still fails it. It runs nightly as its own job in
`.github/workflows/api-fuzz-nightly.yml`, not on pull requests (RT-1467, D5).
Promoting it to a gate is a separate owner decision: it would move back into a
graph-selected PR job once it has been green for a while. Run it locally with
`bash tools/schemathesis/run.sh operator` after `stack-up.sh`.

Operator mode passes `--suppress-health-check=filter_too_much` (RT-1387): the refund-tender
schema's `if`/`then` rules made Hypothesis filter too many generated bodies for
`recordCreditSaleReversal` once RT-1343 added `voucher`, which stopped that operation early and
made the job report "could not run" (RT-1382). Gate and report keep every health check. The
suppression applies to every operator operation, so a sudden drop in a file's "generated" count in
the operator log is the signal to re-check generation.
`tools/schemathesis/__tests__/operator-health-check.test.sh` checks the flag per mode.

A NUL byte in a stored text field is a 400 `validation_error`: the POS sale DTOs
refuse it, and the global filter maps Postgres 22021 to 400 as a backstop.

Settings: seed 38, 200 examples per operation, phases `examples,coverage,fuzzing`,
one worker.

`response_schema_conformance` is not run until RT-53 settles `nullable: true`
semantics.

## Files

| File | Purpose |
| --- | --- |
| `compose.yml` | Postgres 16, Redis 7 and the API image. The API is published on 127.0.0.1 only |
| `pg-init/01-roles.sh` | Domain role (NOBYPASSRLS) and auth lookup role (BYPASSRLS), as in `docs/operations/database-roles.md` |
| `stack-up.sh` | Build, migrate, grant, seed (`bootstrap-pilot`, an owner and a platform admin), sign both in, and switch tenant |
| `run.sh` | `gate`, `report` or `operator` pass |
| `ops.py` | Lists the cookieAuth operations per contract file (runs inside the Schemathesis image) |
| `5xx-baseline.json` | Accepted known 5xx findings |
| `operator-5xx-baseline.json` | Accepted 5xx findings on the operator-envelope run (RT-612) |
| `report-baseline.json` | Accepted `positive_data_acceptance` findings that the contract cannot express (RT-66) |
| `shards.py`, `shard.sh` | The 4-shard PR plan, per-shard selection and the fail-closed fan-in (RT-809) |
| `shard-timings.json` | Measured gate seconds per contract file; the planner balances the shards on it |

## Shard timings

The shard plan balances the gate seconds in `shard-timings.json`. A file with no
timing weighs the median, so `shards.py plan` and `compare` print a `::warning::`
once more than 20% of the files are untimed (RT-1769). Refresh it from the logs of
recent green `schemathesis shard N` jobs (all four shards of several runs):

```bash
gh api repos/<owner>/<repo>/actions/jobs/<job-id>/logs > shard-<job-id>.log   # per shard job
python3 tools/schemathesis/shards.py timings --base tools/schemathesis/shard-timings.json \
  --inventory inventory.txt shard-*.log > tools/schemathesis/shard-timings.json.new
```

`inventory.txt` is `run.sh inventory` output. Each file's seconds are the median
over the logs; a file no log ran keeps its `--base` timing, and a file the
inventory no longer lists is dropped. Check the result with `shards.py compare`.

## Safety

- Every credential is generated per run (`openssl rand`) and masked in the logs.
  The Clerk key is a dummy, because this surface never calls Clerk.
- The worker is not started, so nothing drains the outbox and no request can
  reach ERPNext or any external system. Everything is torn down with `down -v`.
- Raw Schemathesis NDJSON reports are **never** written or uploaded, because they
  contain the session cookie. Only the console output (credentials filtered) and
  a summary are kept.
- Schemathesis runs from `schemathesis/schemathesis:4.28.0`, pinned by digest.

## The 5xx baseline

Each entry accepts **one known 5xx on one operation** until it is fixed. The
baseline is currently **empty**: the last entry (`e92dac`, a second credential
issue returning 500) was removed when RT-62 mapped it to `409 conflict`.

An entry matches on operation + check + failure type + status (`500`). **While an
entry exists, any 500 on that operation is accepted**, not only the known one. Keep
the list short and remove entries as soon as the fix lands:

```bash
BASELINE_UPDATE=1 bash tools/schemathesis/run.sh gate   # records current failures
# edit 5xx-baseline.json: keep only entries with a tracked issue
```

After a fix, run the gate with `--baseline-prune` (or delete the entry by hand)
and confirm it still passes.

## The report baseline

RT-66 aligned the contracts with the server's request validation, so the report
step lists no findings on `main` except the entries in `report-baseline.json`.
Each entry exists because the rule cannot be expressed in the contract, or because
of a Schemathesis artifact. An entry matches the same way as in the 5xx baseline:
**while it exists, any `positive_data_acceptance` 400 on that operation is
accepted.**

| Operation | Why it is baselined |
| --- | --- |
| `POST /api/v1/catalog/erpnext-product-reconciliation/repairs` | Cross-field rule: `confirm` and `re_point` need `mappingId` + `version` (RT-59 class D) |
| `PATCH /api/v1/memberships/{membership_id}` | Cross-field rule: `store_ids` must be empty for `all` and non-empty for `specific` |
| `POST /api/inventory/v1/stores/{storeId}/movements` | Cross-field rule: the quantity sign must match `movementType`, and `outbound` and `adjustment` need a non-blank `reason` |
| `POST /api/v1/memberships/invite` | `role_code` must name an existing role (state-dependent; answered 400 `Unknown role_code`) |
| `GET /api/v1/audit/events` | Opaque base64url `cursor` whose decoded content is validated; not expressible as a pattern |
| `GET /api/v1/admin/outbox/dead-letters` | Same opaque base64url `cursor` |
| `POST /api/v1/catalog/unknown-items/bulk-dismiss` | Schemathesis 4.28 artifact: a fuzzing case with a negative component is relabelled positive after a resource-pool draw and sent without the declared, required `Idempotency-Key` |
| `POST /api/v1/connector/instances/{id}/credentials/rotate` | Same Schemathesis artifact |
| `POST /api/v1/connector/credentials/{credentialId}/revoke` | Same Schemathesis artifact |

RT-180 removed the `GET /api/v1/catalog/erpnext-sync-ops/reconciliation-runs`
entry: the run cursor now rejects an out-of-range timestamp with 400 instead of
500, and the contract declares its `<timestamp>|<id>` pattern.

Record or refresh entries with `BASELINE_UPDATE=1 bash tools/schemathesis/run.sh report`,
then keep only entries with a reason in this table.

## Running locally

```bash
bash tools/schemathesis/stack-up.sh          # builds images, prints "Stack ready"
bash tools/schemathesis/run.sh gate
bash tools/schemathesis/run.sh report
set -a; . "${TMPDIR:-/tmp}/api-fuzz/stack.env"; set +a
API_IMAGE=api-fuzz-api:local docker compose -p api-fuzz -f tools/schemathesis/compose.yml down -v
```

Needs Docker, `curl` and `openssl`. Output, including the session cookie, goes to
`$FUZZ_OUT` (default `${TMPDIR:-/tmp}/api-fuzz`, outside the repo).
