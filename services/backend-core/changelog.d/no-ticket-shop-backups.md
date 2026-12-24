### Added
- RTV-128: encrypted PostgreSQL backups off the server (every night, and every change within 5 minutes), a restore
  drill, and `deploy/shop/postgres/wipe.sh`, which puts the test database aside and makes an empty one (a dry run
  unless `--apply`). `deploy/shop/backup-storage.yaml` describes the store for AWS. Not switched on anywhere. Runbook: `docs/operations/shop-backup-restore.md`.
