### Added
- RT-1635 `[GATED: contract, migration]`, owner authorization RT-1491 c19465 (slice B, Gap 2):
  the POS heartbeat accepts `void_queue` and `return_queue` (unsettled voids and returns:
  `pending`, `held_previous_pairing`; `pos-device-health.openapi.yaml` 1.2.0-draft,
  `pos_contract_revision` 4). Migration 0146 stores them as nullable `device_health` columns,
  and the Count Cut barrier blocks a device whose void or return queue is non-zero
  (`queue_pending`) or not reported (`queue_unknown`); readiness names that device.
