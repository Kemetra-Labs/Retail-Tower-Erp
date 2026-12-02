### Added
- RT-1636 `[GATED: contract, migration]`, owner authorization RT-1491 c19465 (slice C, Gaps 1
  and 3): a per-device event sequence. The sale capture, void, cashier void and return bodies
  accept an optional `deviceSeq` (`pos-sales/sales.yaml` 1.31.0-draft; not hashed), recorded in
  the new `device_event_seqs` table (migration 0148) once Backend-Core settled the event. The
  heartbeat accepts `device_seq` (`pairing_floor`, `last_issued`; `pos-device-health.openapi.yaml`
  1.3.0-draft, `pos_contract_revision` 5). The Count Cut barrier blocks a device with a sequence
  gap (`queue_pending`) or no reported sequence (`queue_unknown`); readiness names that device.
  Deploy: `docs/operations/sql/pos-device-health-domain-grants.sql` now also grants
  `device_event_seqs` (it runs every release, before the API).
