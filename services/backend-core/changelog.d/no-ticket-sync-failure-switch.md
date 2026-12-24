### Changed
- RTV-128: `docker-compose.prod.yml` forwards `SYNC_FAILURE_ALERT_ENABLED` to the worker. The failure email stays off
  unless it is `true`, which needs `SYNC_FAILURE_ALERT_DATABASE_URL` first.
