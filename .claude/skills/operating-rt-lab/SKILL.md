---
name: operating-rt-lab
description: Use when reading, verifying, deploying to or debugging the Retail Tower AWS lab (lab-01, lab-02, lab-03, the rt9 lab tenant) — which versions run there, /rt/lab/live-state, deploy-system-lab, SSM Run Command, Datadog "No Data" for the lab, a GitHub OIDC trust policy for an AWS role, running the packaged POS against the lab, a Cloudflare 403 on a lab hostname, provisioning synthetic cashiers with the lab-fixtures CLI, or running k6 load tests against the lab.
---

# Operating the RT lab

## Overview

The lab is the owner's non-production AWS environment. It is real infrastructure under the owner's
root credentials, so every host action needs the owner's yes, and every result is labelled with
where it came from. The release procedure itself is in `system/releases/README.md`; reusable lab
procedures are child pages of the Confluence "Lab and Bench Runbook" (page 18874418).

**Related:** `aws-core:aws-iam` (trust policies), `driving-electron-via-cdp` (driving the POS UI),
`troubleshooting-windows-dev` (Git Bash path traps), `executing-rt-issue` (where evidence goes).

## The lab

- SSM-managed hybrid nodes in us-east-1, found by SSM tag `Host=`: **lab-01** Backend-Core
  (`dp2-api`, `dp2-worker`, caddy, redis, Datadog agent), **lab-02** Postgres and backups,
  **lab-03** ERPNext v16 (compose project `rt-erp`, site `lab.localhost`).
- **rt9** is the lab tenant and store, not a host.
- AWS CLI: use only the IAM-user profile `rt-readonly`; never root, the `default` profile, or an MCP
  server that signs in as root (check `aws sts get-caller-identity` first; stop and say so if it
  shows root). In Git Bash, any `/rt/...` name needs `MSYS_NO_PATHCONV=1` or it reads as missing.
- Poll SSM with `aws ssm get-command-invocation ... 2>$null | ConvertFrom-Json` in PowerShell, so
  stderr noise does not break the JSON.

## Reaching the lab from outside

- The public hostnames sit behind Cloudflare with Bot Fight Mode on. Server-to-server callers
  (the ERPNext connector on lab-03) need an owner-made IP Access **Allow** rule; never turn Bot
  Fight Mode off or change Cloudflare rules yourself.
- Probe with `curl -4`: a Windows client may go out over IPv6, which the IPv4 allow rule does not
  cover, and the resulting 403 is not a lab fault.
- The connector's Backend-Core base URL must be `https://` (an `http://` URL is refused).

## Rules for host access

- SSM Run Command is an action on the host: name the hosts and exact commands, get the owner's yes,
  keep commands read-only.
- Never print secrets: never `cat` ERPNext `site_config.json` / `common_site_config.json`; read one
  env var with `docker inspect <c> --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E '^NAME='`.
- Generate SSM `--parameters` JSON with a script (`json.dump`), never a hand-escaped heredoc.
- Evidence from a local WSL bench is labelled "local disposable bench", never "lab" or "rt9".

## "What runs on the lab?"

Report three sources separately; only the third proves the hosts:
1. **Record:** the newest live ledger of `deploy-lab`, `deploy-console-lab`, `deploy-erp-lab`,
   `deploy-system-lab` (`gh run download`; 90-day retention).
2. **State record:** SSM `/rt/lab/live-state` (version, per-product status, `inflight` or `dirty`).
3. **Host-observed:** read-only `docker ps` and the `org.opencontainers.image.revision` labels via
   SSM; for the Console (static files, no container) read `readlink /opt/dp2-console/current` and
   that release's `version.json` (`sha`, `backendContractPin`) on lab-01.
If they disagree, report it; do not resolve it yourself.

For a verification session, `node services/backend-core/scripts/lab/lab-readback.cjs` (RT-1474) takes
reads 2 and 3 plus the lab-02 migration ledger and the API's boolean `*_ENABLED` switches in one
read-only pass and prints one Markdown evidence block. It refuses root. Show the owner
`--dry-run` (every host script, nothing sent) and get their yes before the real run, since it
sends SSM Run Commands.

## `/rt/lab/live-state`

Written only by live lab deploys (begin `inflight`, finish with the ledger outcome). Agents never
write, delete or re-seed it. A `dirty` or `inflight` product is cleared by a ledger-proven deploy
of that product or by the owner (README steps 1a and 7).

## System deploys (`deploy-system-lab.yml`)

- A new combination is a new `system/releases/lab-YYYY.MM.N.json` (draft with
  `.github/release/draft_manifest.py`), merged by PR; never edit a deployed manifest.
- Leave `current_manifest` empty: gate G9 resolves it from the live-state record. A wrong value is refused.
- A Backend-Core release usually needs a Console release whose PIN equals that commit (G3).
- The POS compatibility fleet baseline must be under 7 days old, or `FAIL_STALE_FLEET` refuses.
- Dry run first; the live run needs the owner's `aws-lab` approval. New required env keys on lab-01
  and SSM document or IAM changes are owner steps.

## Release prerequisites and a stopped Backend-Core deploy

Found on 2026-11-25 (RT-2 comments 18831, 18839; fixed by RT-1603). The `lab-2026.11.14` run stopped
twice on a missing release prerequisite: the role migration 0132 needs, then `LOOKUP_DB_ROLE` in
lab-01 `grants.env` (RT-1558). The document had already swapped the wrapper and `backend.env`, so
each rerun was refused at G-Host (`wrapper-does-not-use-the-current-release`) until the files were
restored by hand.
- Before a release whose migrations or grants step need something new, read the target release's
  `docs/operations/database-roles.md` and `deploy/grants.env.example`. Superuser steps and new
  `grants.env` keys are owner steps on lab-02 and lab-01, done before the live run.
- From RT-1603 on, the G-Prereq gate checks both read-only, from the target bundle, before anything
  changes: `RT_FAIL gate=G-Prereq reason=grants-env-incomplete` or `release-prerequisite-missing`
  means nothing on the host moved. The missing item is named only in lab-01's root-only
  `/var/log/rt-deploy/deploy-<run>.log`, read with the owner's yes. `RT_GATE ... skip` means the
  target bundle predates the checks, so nothing was checked.
- A new superuser prerequisite belongs in `docs/operations/sql/release-prerequisites.sql` in the
  same PR as its migration (a spec ties every migration whose HINT says "As a superuser" to a check).
  The document runs whatever the bundle ships, so no new SSM document version is needed.
- A stop after the swap but before `up -d` now restores the wrapper and env
  (`RT_REVERT restored-pre-deploy-config`) and stops that run's revert timer
  (`RT_REVERT cancelled-after-restore`), so a rerun needs nothing on the host. Migrations that ran
  stay applied. Without the `cancelled-after-restore` line (the revert claimed first, or the stop
  failed), G-Host refuses while any `rt-deploy-revert-*` unit is active or elapsed
  (`an-earlier-auto-revert-is-armed-or-elapsed`): check `systemctl list-units --all
  'rt-deploy-revert-*'` before a rerun. On 2026-11-25 the fired units cleared themselves.
- `restore-pre-deploy-config-failed`, or a document version older than RT-1603: the pre-deploy
  copies are in `/var/lib/rt-deploy/<run>/` (`dc`, `backend.env`). The owner restores them and
  compares them with `cmp`.
- A change to the document lands only when the owner publishes it (`system/releases/README.md` step 7).
  Until then the lab runs the old version. Check the default version before you rely on a new gate.

## Backups, restores and the step from lab to shop (RTV-128)

Runbook: `services/backend-core/docs/operations/shop-backup-restore.md`. Traps found while building it:
- After an ERPNext restore, Backend-Core does not offer already posted sales again. Run `erp-restore-reoffer` **before**
  the ERPNext workers start.
- A restored ERPNext copy holds the real Connector credential. Never start its scheduler or workers, and keep it on an
  `internal` Docker network, or it takes the live server's sales.
- After a PostgreSQL restore, the Connector's saved place in the posting feed is ahead of Backend-Core's counter, so new
  sales are skipped without an error. Clear the place (the ERPNext `deploy/shop/README.md`) and empty Redis.
- `deploy/lab/restore.sh` writes its database volume into `compose.yml`, so the volume names in `erp.env` stop working
  until that line is put back. `restore.sh` and `wipe.sh` check it and refuse.
- An empty database plus `migrate` is not a working one: the domain role's oldest table rights are in no script here.
  `wipe.sh` saves them to a file to run after `migrate`.
- `pg_restore --list` hides the database's own rights and settings unless `--create` is also given.
- `wipe.sh` on either server is a dry run by default. `--apply` needs the owner's own yes, every time.

## Datadog "No Data" is not "lab down"

The lab agent sends to the **EU** site (`datadoghq.eu`), and since RT-1276 so do the repo defaults
(`DD_SITE` in `docker-compose.prod.yml`, `prod.env.example` and `deploy/datadog/apply.mjs`); an
explicit `DD_SITE` still wins. Older connector setups and monitors may still point at the old us5
org, which receives nothing. Before concluding anything, confirm the reader is on the EU org
(hosts include `retail-tower-lab-01`) and, with the owner's yes, read the agent's `DD_SITE` only.

## lab-02 Postgres listening on localhost only (RT-1244, RT-1736)

Symptom: Backend-Core api/worker log `connect ECONNREFUSED <lab-02 private IP>:5432`, while
`postgresql@16-main` is `active` and the Datadog postgres check (which uses `127.0.0.1`) is OK.
Check on lab-02 through SSM: `ss -ltn | grep 5432`. If only `127.0.0.1:5432` listens, the Postgres
log has `could not bind IPv4 address ... Cannot assign requested address`.

Cause seen on 2026-12-08: unattended-upgrades ran needrestart (stock config), which restarted
`postgresql@16-main` and `systemd-networkd` in one batch. ens5 is DHCP, and networkd
deletes and re-adds the address on restart (8-15 ms gap), so Postgres lost the bind race. Postgres
never retries a failed bind. Recovery: `systemctl restart postgresql@16-main` (owner approval), then
re-check `ss`, lab-01 `/api/v1/health/ready` and Sentry.

Prevention (RT-1737, RT-1739): lab-02 has `/etc/sysctl.d/60-rt-postgres-nonlocal-bind.conf`
(`net.ipv4.ip_nonlocal_bind = 1`), so Postgres can bind its private address even in the few ms
networkd has removed it. netplan `critical: true` (`KeepConfiguration=true`) was tried and does
**not** close the gap on systemd 255: `ip -ts monitor` still shows networkd delete and re-add the
DHCP address on every restart (8-15 ms), so it was reverted. `apt-daily-upgrade.timer` has a fixed,
staggered drop-in (lab-03 23:00, lab-01 00:00, lab-02 01:00 UTC, `RandomizedDelaySec=15m`).
Detection (RT-1738): a lab-02 agent `tcp_check` (instance `lab02_postgres_private`) to its own
private address and the `p1-lab02-postgres-listener` monitor (filters by `host`, so keep it the only
`tcp_check` on lab-02); the existing `p1-api-down` and
`p1-worker-no-data` monitors also fired on 2026-12-08. A test that runs
`systemctl restart systemd-networkd postgresql@16-main` does not reproduce the race (Postgres takes
~200 ms to stop, so it binds after the address is back). Do not fix this by `listen_addresses='*'`
or by disabling automatic updates (owner constraint, 2026-12-08).

## GitHub OIDC trust for an AWS role

The repo's `sub` is the immutable form
`repo:Kemetra-Labs@340160100/Retail-Tower-Erp@1430288487:<ref or environment:NAME>`; the plain
`repo:Kemetra-Labs/Retail-Tower-Erp:...` form fails. Copy the claim set the deploy role uses
(`services/backend-core/deploy/lab/oidc-claims-check.cjs`): pin `repository_id`,
`repository_owner_id`, `job_workflow_ref`, and `environment` only for jobs that have one. The owner
applies IAM changes.

## Packaged POS against the lab

- Do not build it locally (native modules need Visual Studio C++ tools). Use the CI artifact
  `pos-pulse-win-unpacked-<sha>` from `pos.yml` (main pushes only, kept 1 day):
  `gh run download <run-id> -n pos-pulse-win-unpacked-<sha> -D <new empty dir>`.
- Set `VITE_API_BASE_URL` to the lab API endpoint (ask the owner for it) as a process-scope env
  var; unset, the app uses `https://example.invalid` and cannot pair.
- Launch with process-scope env vars only (never `setx`) and a fresh `--user-data-dir` under a
  short root such as `C:\rt\<name>` (a Windows absolute path; do not rely on 8.3 conversion, which
  returns the long path when no 8.3 name exists). Create the directory, confirm the launch user can
  write to it, and keep the whole path under 60 characters (a conservative bound below the
  260-character Windows limit, not a measured Chromium limit); stop and do not launch if any fails. A path Electron cannot create (too
  long or denied) is silently ignored and the app opens the owner's real `%APPDATA%\pos-pulse`
  profile, running migrations on it at startup, before any later check can catch it.
- Before any interaction, verify isolation: the scratch dir gains `pos-pulse.db`, and the real
  profile's files do not change.
- Check which identity-provider env names the lab expects (names only) before preparing sign-in.
  The POS needs, as process-scope env vars, `VITE_API_BASE_URL`, `DESCOPE_PROJECT_ID` (without it
  every sign-in fails with "invalid credentials") and the `POS_PULSE_FEATURE_*` flags for the flows
  under test (`CART`, `PRODUCT_SEARCH`, `PAYMENTS`, `SALE_FINALIZATION` set to `1`; the cart stays
  disabled without them). Set the flags not under test to `0`.
- The cashier roster shows only cashiers with access to the till's store. A till on a store with no
  ERP mapping captures sales that the connector rejects as `unmapped_store`.

## Cashier admission and synthetic cashiers

- A cashier holds one active admission at a time; a second terminal gets `active_elsewhere`. Sign
  the cashier out from the POS ("خروج", reason `device_end`) before a k6 run reuses them; closing
  the app does not end the admission. Admissions expire after 12 hours.
- Synthetic cashiers come only from the guarded lab-fixtures CLI (RT-1309), never from direct DB
  writes or the Console: `docker exec -e RT_LAB_FIXTURES=enabled dp2-api node
  dist/cli/lab-fixtures.js status|provision [--dry-run] --tenant <id> --store <id> --count <n>`.
  It refuses outside database `rtlab`, an allow-listed synthetic tenant and a Descope test project.
  Run `--dry-run` first; `provision` needs the owner's yes and a non-empty
  `DESCOPE_MANAGEMENT_KEY` on lab-01 (an owner step). Descope test users need an email or phone
  (`E011002`); fixtures use `@fixtures.invalid`, which needs Backend-Core with #492.

## Reading ERPNext rows and logs on lab-03 (read-only, with the owner's yes)

Found in RT-1351, where the A1c rejection had to be explained from the host:
- Host: find the instance with `aws ssm list-tags-for-resource --resource-type ManagedInstance`
  (tag `Host=lab-03`). Run `AWS-RunShellScript` with the `rt-readonly` profile.
- Send one script, not many commands: base64 the shell script and the Python script (`echo <b64> |
  base64 -d | bash`) so no quoting survives to SSM. Output is capped near 24 000 characters:
  `head` and `cut` every section.
- Query through the backend container, not `bench mariadb` quoting:
  `docker exec -i <rt-erp backend> bash -c 'cd /home/frappe/frappe-bench/sites && ../env/bin/python -'`
  with a script that does `frappe.init(site="lab.localhost", sites_path=".")`, `frappe.connect()` and
  `SET SESSION TRANSACTION READ ONLY` first. In `frappe.db.sql` strings, `%` breaks without
  parameters (`not all arguments converted`): use `left()`, `locate()` and `mod()` instead of `LIKE '%…'`.
- Logs are in `/home/frappe/frappe-bench/logs/` and shared by every `rt-erp-*` container; the posting
  events are in `retail_tower_posting.log`. Only ERROR-level events survive (RT-409), so a posted sale
  leaves no line there: its proof is the Posting Log row and the Sales Invoice.
- `Scheduled Job Log` was empty for the posting poller while its `create_log` was 0. Since RT-1354 the
  poller turns `create_log` on at the start of every run (`connector/scheduling.py`; the first run after a
  deploy still stamps its end), so it holds one row per run (`creation`, `status`), kept 7 days by default
  (the site's Log Settings decides): read poll cadence from it. On a
  build without RT-1354 use the `Scheduled Job Type.last_execution` and the Posting Log `creation` gaps.
- The scheduler's "Skipped queueing … found in queue" lines in `scheduler.log` are how Frappe prevents
  two runs of one job.
- Frappe cron jobs: `last_execution` is the END of the run when `create_log` is 0 and the START when it is
  1; the next run is due at the first cron boundary after it. A run that ends past the next minute
  boundary makes the next tick skip it (RT-317: 7 polls in 15 minutes, lag p95 61 s to 116 s). The
  scheduler's tick phase is fixed by when the scheduler process started, so a deploy moves it.
  `hooks.py` cannot set `create_log` (Frappe keeps the stored value once the row exists), and a migrate hook
  would make the release `restore` class (RT-927), so the poller sets it.
- Datadog EU holds no lab-03 logs (the agent covers lab-01), so an empty Datadog search proves nothing.

## A refused Connector credential (401 from Backend-Core)

Found in RT-1428: the lab Connector's bearer token (`auth_tokens`, issued by hand) expired and every
poller was refused each minute until the owner re-issued it.
- Telling the cases apart in Sentry (`erpnext-connector`): a **403** is the Cloudflare edge or a guard, a
  **401** is the token (expired, revoked or wrong). Sentry groups both under one issue title, so list
  the events, never read the title. The 401 `expires_at` is in `auth_tokens` on lab-02 (read-only).
- Since RT-1429 the Connector opens an *auth circuit*: one Sentry event (`outcome=auth_failure`) and one
  `connector.auth_circuit.opened` line, then one probe per 60 s to 15 min window. `connector.auth_circuit.closed`
  marks recovery. A changed token (or credential id) is a new circuit key, so pasting the re-issued token
  takes effect on the next tick; `bench execute ...auth_circuit_store.reset_auth_circuit` forces a probe.
  Set `dp2_credential_expires_at` so the expiry warning fires first.
- Since RTV-44 the Connector's heartbeat carries `siteTimezone`, and the body is strict: deploy Backend-Core
  before that Connector, and do not roll Backend-Core back past RTV-44 while it runs. The older Backend-Core
  answers every beat with 400 and the Connector turns `stale`. Roll the Connector back first.
- A silent Connector is still found by Backend-Core's stale rule (5 min without a heartbeat), not by the
  Connector's own log.
- **Fixing it (RT-1434):** follow "Post-cutover: operating the credential" in
  `integrations/erpnext-connector/docs/runbooks/connector-credential-cutover.md`. The Connector
  renews its own credential since RTV-119, but only where Backend-Core has `CONNECTOR_SELF_RENEWAL_ENABLED=true`:
  check that switch before you say it renews itself. Forced rotation by the provisioner is **not live**. Where the
  switch is off, and for a leak, the human rotation is the only working path, and a managed registration needs a
  platform admin. Move the secret only by clipboard into the Connector Settings form over an SSM
  port-forward to lab-03 `127.0.0.1:18000`. Never move the secret by command line, environment
  variable, file or log (RT-1352 PD7). The RT-1428 recovery on 2026-11-16 broke that rule and is not a
  procedure to copy.
- A lost secret is rotated again with a new `Idempotency-Key`; the same key returns 409 and no secret.

## k6 against the lab

- Run the harness in `services/backend-core/loadtests/k6` with `grafana/k6` in Docker under
  `op run`, so terminal tokens stay in 1Password (`op://...` references, never values).
- Start with one sale (1 VU, 1 iteration) and prove the whole path: capture `201`, one row in
  Backend-Core, `posted` with a `document_ref`, exactly one ERPNext Sales Invoice, no new Sentry
  issue. Only then scale.
- `LOAD_UNIT` must be a UOM that exists in ERPNext (default `unit`); an unknown one fails posting
  with `UnmappedUnit`, which looks like a stock problem but is not.

## Common mistakes

- Answering "what runs" from memory or from the ledger alone.
- Reporting a deleted parameter from a Git Bash read.
- Setting `current_manifest` by hand.
- A long `--user-data-dir` path.
- Launching the POS without `DESCOPE_PROJECT_ID` or the feature flags.
- Reading a Cloudflare 403 from an IPv6 probe as a lab fault.
- Starting a k6 run while the cashier is still signed in on a POS till.
- Starting a live Backend-Core run before the owner has done the target release's superuser and
  `grants.env` prerequisites.
