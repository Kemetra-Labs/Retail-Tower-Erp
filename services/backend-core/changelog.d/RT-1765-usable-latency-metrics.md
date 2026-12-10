### Fixed
- RT-1765: latency metrics are usable. `http_request_duration_seconds`,
  `redis_command_duration_seconds`, `worker_job_duration_seconds` and
  `outbox_drain_duration_seconds` now declare seconds-scale buckets (0.005 s to
  10 s, or 60 s for jobs and outbox drains); the SDK's millisecond defaults made
  every p50/p95/p99 read "5". The `outbox_pending_total` gauge query is served by
  the existing partial indexes instead of a full table scan. Liveness and
  readiness probes are no longer traced, and the lab p95 monitor thresholds are
  anchored to measured span latency (warn 0.15 s, alert 0.3 s).
