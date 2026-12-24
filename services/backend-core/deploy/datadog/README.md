# Datadog monitors and dashboard (RT-637, OBS-8)

These are the Datadog EU1 (`datadoghq.eu`) definitions for the servers (`env:staging` while they are the lab, `env:pilot` once they are the shop), kept as code. Datadog is the target. This directory is the source of truth, so change the JSON here and re-apply. Don't edit in the Datadog UI.

| File | What |
| --- | --- |
| `monitors.json` | 9 P1 and 8 P2 metric/service-check monitors |
| `synthetics-api-health.json` | P1 Synthetics API test on `https://lab.kemetralabs.com/api/v1/health/ready` |
| `dashboard-retail-tower-lab.json` | The "Retail Tower — lab" dashboard |
| `apply.mjs` | Idempotent create-or-update through the Datadog API |

## Alert policy (OBS-0 D8, amended 2026-10-17)

- **Email only.** P1 and P2 both go by email. Telegram is parked: adding it later means changing the notification handle, not rewriting the monitors.
- **Every metric monitor also alerts on missing data** ("no telemetry ≠ healthy"). The one exception is `p2-api-p95-latency`: health probes are untraced since RT-1765, so an idle lab legitimately sends no request spans; API liveness is `p1-api-no-data` and the Synthetics readiness check. `p1-worker-no-data` does it through `default_zero`, so missing data raises its main alert, with a no-data backstop. The Synthetics test always runs, so it has no no-data state.
- **No addresses in the repo.** Messages carry the `__ALERT_RECIPIENTS__` placeholder, and `apply.mjs` fills it from `ALERT_RECIPIENTS` at apply time.
- **No PII and no business payloads** in messages or queries (OBS-1). Tags are limited to the OBS-1 set: `env`, `service`, `version`, `route`, `status_class`, `host`.

| Key | Pri | Signal | Fires when | No data after |
| --- | --- | --- | --- | --- |
| `p1-host-down` | P1 | service check `datadog.agent.up`, multi-alert by `host` | agent check CRITICAL on 2 consecutive runs | 5 min |
| `p1-api-down` | P1 | Synthetics GET `/api/v1/health/ready`, 2 locations, every 5 min, 1 retry | not 200, not JSON, or over 5 s | n/a |
| `p1-api-no-data` | P1 | `dp2.db_pool_in_use` (api scrape) | no-data only | 10 min |
| `p1-worker-no-data` | P1 | `trace.worker.heartbeat.hits{service:backend-worker}` (force-sampled liveness span, every 5 min) | no heartbeat in 30 min (`default_zero`: missing data alerts here) | 60 min (backstop) |
| `p1-lab02-postgres-listener` | P1 | service check `tcp.can_connect` on `host:retail-tower-lab-02` (lab-02 host agent `tcp_check` instance `lab02_postgres_private` to its own private address :5432; RT-1738) | CRITICAL on 2 consecutive failed runs | 5 min |
| `p1-disk-space` | P1 | `system.disk.in_use` by `host`, without snap's always-full `/dev/loop*` | warn 75%, alert 85% | 30 min |
| `p1-backup-postgres-late` | P1 | `rt.backup.age_seconds{service:backup-postgres}`: age of the newest good daily copy off the server ([backup_check.py](../shop/postgres/backup_check.py)) | over 26 h | 30 min |
| `p1-backup-postgres-monthly-late` | P1 | `rt.backup.age_seconds{service:backup-postgres-monthly}`: age of the newest good monthly copy | over 32 days | 30 min |
| `p1-backup-postgres-changes-waiting` | P1 | `rt.backup.wal_waiting_seconds`: the oldest database change not yet copied off the server | over 15 min | 30 min |
| `p1-backup-erpnext-late` | P1 | `rt.backup.age_seconds{service:backup-erpnext}` (hourly copies) | over 3 h | 30 min |
| `p1-connector-stale` | P1 | `dp2.http_request_count` 2xx on the Connector's heartbeat route | none accepted in 15 min (`default_zero`: missing data alerts here) | 60 min (backstop) |
| `p2-api-5xx-rate` | P2 | `dp2.http_request_count` 5xx / all, 15 min | warn 2%, alert 5% | 30 min |
| `p2-api-p95-latency` | P2 | `p95:trace.http.server.request`, 30 min | warn 0.15 s, alert 0.3 s (RT-1765: measured p95 25 ms, p99 46 ms) | off (see below) |
| `p2-api-db-pool-waiters` | P2 | `min(last_10m)` of `dp2.db_pool_waiters` | above 0 for 10 min | 20 min |
| `p2-api-signin-fail` | P2 | `sum(last_15m)` of `dp2.auth_signin_failure.count` (RT-626: failed credentials plus sign-in 429s, all accounts and clients) | warn 50, alert 100; starting defaults, calibrate on real traffic | 30 min |
| `p2-api-provider-signout-fail` | P2 | `sum(last_30m)` of `dp2.auth_provider_signout_failure.count` (RT-1327: Descope `logoutall` after a provider password reset still failed after one retry) | alert above 0 | 60 min |
| `p2-lab02-postgres` | P2 | `postgresql.percent_usage_connections{host:retail-tower-lab-02}` | warn 70%, alert 80% | 10 min |
| `p2-lab03-mariadb` | P2 | `mysql.performance.threads_connected{host:retail-tower-lab-03}` | warn 100, alert 120 (max 151) | 10 min |
| `p2-lab03-redis` | P2 | count of reporting `redis.net.clients` series by `redis_host` on lab-03 | under 2 (10-min avg) | 10 min |

## Known limits

- **New hosts join `p1-host-down` only when tagged `env:staging`.** This covers lab-02 and lab-03 once OBS-7 (RT-636) runs their agents. Each new host gets a 5-minute grace period (`new_group_delay`) after it first reports.
- **The worker has no metrics in Datadog.** Its Prometheus listener binds `127.0.0.1:9091`, so the agent cannot scrape it.
  - Queue lag (`queue_lag_seconds`) and the outbox backlog (`outbox_pending_total`) are not monitored.
  - `p1-worker-no-data` watches a trace signal instead: the `worker.heartbeat` span (RT-684). Since RT-684 (RT-638 finding F-B) the outbox drainer's idle poll is untraced, so ordinary worker spans stop while the lab is idle. After each successful poll, the drainer records a `worker.heartbeat` root span at most every 5 minutes. It is force-sampled, so it bypasses the 10% ratio. A healthy worker sends about 6 in any 30 minutes, however long it has been idle. A dead worker, a hung poll loop, or a worker that cannot reach its database sends none, and the monitor alerts within about 30–35 minutes.
  - The query uses `default_zero` because trace metrics have no points in an empty window. Datadog then evaluates missing data as 0, so missing heartbeats raise the alert itself; that alert also covers a down agent or OTLP receiver. `notify_no_data` (60 min) is kept only as a backstop in case `default_zero` yields no series at all, for example when the metric has never reported. A monitor that has never seen any data may not alert, so create it only after heartbeats are arriving.
- **p95 comes from 10%-sampled spans.** At lab traffic, the p95 is close to the slowest sampled request. Health probes (`/api/v1/health/live`, `/ready`) are not traced since RT-1765, so they no longer dilute it. Since RT-1765 the `http_request_duration_seconds` histogram also has seconds-scale buckets, so its per-route quantiles are usable too.
- **Trace metrics carry the api container id as `host`, not the lab host name.** Never filter APM widgets or monitors by `host`.
- **`p2-api-signin-fail` only alerts; it never blocks** (RT-574 issue 5d: an enforced global cap would itself be a lockout DoS). The counter is exported at 0 for both causes from boot, so a quiet API still reports data. The query therefore has no `default_zero`, and missing data really means a broken scrape, not a quiet period. `apps/api/test/deploy/datadog-signin-failure-monitor.spec.ts` pins the query, the scrape allowlist and the thresholds.
- **`p2-api-provider-signout-fail` means Descope sessions may have survived a password reset** (RT-1327). The reset itself succeeded and Backend-Core sessions were revoked; only the provider-side sign-out failed (an outage is retried once first). The counter is exported at 0 from boot, so the query has no `default_zero`. To end an affected user's provider sessions by hand, sign them out of all sessions in the Descope console. `apps/api/test/deploy/datadog-provider-signout-monitor.spec.ts` pins the query, the scrape allowlist and the threshold.
- **`p1-lab02-postgres-listener` needs the lab-02 agent's `tcp_check`** (`/etc/datadog-agent/conf.d/tcp_check.d/conf.yaml`, instance `lab02_postgres_private`, host = lab-02's private address, port 5432). The monitor filters by `host` because OBS-1 allows no `instance` tag, so it must stay the only `tcp_check` on lab-02: a second instance there (for example one to `127.0.0.1:5432`) would be counted in the same group and could hide a failure or the no-data alert (accepted risk, RT-1738). If the lab-02 agent itself stops, this monitor's no-data alert pages alongside `p1-host-down`. That file lives on the host, like the lab-02 postgres check (RT-636), not in this repo. The postgres check connects to `127.0.0.1`, so it stays OK when Postgres has lost its private-address listener (2026-12-08, RT-1244); this check catches that case.
- **`p1-connector-stale` counts all Connectors together** (RTV-128). With one shop that is exact. With more, a healthy one hides a silent one: then it needs one count per Connector, and a tag for it.
- **The backup monitors alert until the backups are switched on.** The two checks run on the servers only after the steps in the [backup runbook](../../docs/operations/shop-backup-restore.md). Apply these monitors after that. A monitor that never saw a value may also stay silent, so check that both values arrive first.

## Apply

Run this from the repo root. Read the keys from 1Password inside the same command. Never write them to a file or echo them.

```bash
DD_API_KEY="$(op read 'op://<vault>/<item>/<field>')" \
DD_APP_KEY="$(op read 'op://<vault>/<item>/<field>')" \
ALERT_RECIPIENTS='<address>[,<address>]' \
node deploy/datadog/apply.mjs
```

`node deploy/datadog/apply.mjs --dry-run` lists what would be applied, with no network calls.

**`--env pilot` once the servers are the shop** (RTV-128). Every query filters on the servers' label, so on the day `DEPLOYMENT_ENVIRONMENT` and the host agents' `env` change from `staging` to `pilot`, run the same command with `--env pilot`. It updates the same monitors; it makes no copies. From then on always pass it: a run without it points every alert back at `staging`, where nothing reports, and they all fire.

## Runbook

- **Host down / agent not reporting:**
  1. Check the host in Lightsail.
  2. On lab-01, check `docker ps` for `dp2-datadog-agent` (compose profile `datadog`).
  3. If only the agent is down, sales and postings are unaffected: telemetry never blocks them (OBS-1 §5).
- **API down:**
  1. `curl -s https://lab.kemetralabs.com/api/v1/health/ready`.
  2. Check the api container and the Caddy logs on lab-01.
- **No data from api or worker, while the host is up:** check the api `:9464` scrape and the agent's OTLP receiver (`:4318`).
- **5xx, latency or pool waiters:** start in Sentry project `backend-core`, then use this dashboard.
