### Changed
- RT-1769: `tools/schemathesis/shard-timings.json` is refreshed from the gate
  logs of 8 recent green runs (all 59 contract files measured, 8 samples each),
  so the 4 PR shards balance at about 340-347 s of fuzzing each instead of
  258-438 s. `shards.py timings` rebuilds the file from CI shard logs, and
  `shards.py plan`/`compare` warn when more than 20% of files are untimed.
