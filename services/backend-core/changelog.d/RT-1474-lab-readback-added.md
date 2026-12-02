### Added
- RT-1474: `scripts/lab/lab-readback.cjs`, a read-only one-pass lab baseline for verification
  sessions (AWS identity with a root refusal, `/rt/lab/live-state`, lab-01/lab-03 container
  revisions, the Console release, boolean `*_ENABLED` switches with any other value redacted on
  the host, and named migrations in the lab ledger under a read-only transaction). Prints one
  Markdown evidence block; `--dry-run` shows every host script before anything is sent.
