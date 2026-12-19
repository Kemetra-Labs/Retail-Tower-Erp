### Changed
- RT-1711 (RTV-1 simplification lane): the email, audit and sale-processing queue workers now extend the shared
  `RepeatableWorker` base (RT-1210) instead of each carrying their own copy of the BullMQ start/close/shutdown glue.
  A new `writeWorkerErrorLine` helper writes the worker `error` line for these three and the audit and outbox
  retention workers.
  - Queue names, `DEFAULT_WORKER_OPTIONS`, DI tokens, the sale worker's quarantine-to-`UnrecoverableError`
    mapping and the stderr line (`level`, `component`, `message`, `name`) are unchanged.
  - Four unused `WORKER_FACTORY` re-exports are removed; the code-health baseline drops (unused exports 167 to 162,
    clones 300 to 297, duplicated lines 3,388 to 3,318).
