### Changed
- RT-1770: every service in `docker-compose.prod.yml` (and so the release
  override layered on it) uses a shared `x-logging` anchor: json-file with
  `max-size: 10m`, `max-file: 5`, so container logs no longer grow without bound
  on lab and production hosts. Log content and levels are unchanged.
