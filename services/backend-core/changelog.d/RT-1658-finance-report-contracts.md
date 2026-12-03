### Added
- RT-1658 `[GATED: OpenAPI]`, W10 I-1 (Epic RT-1653; RT-1448 blueprint D5, D6,
  D7, D8, D9): contract-only OpenAPI for the first financial statement read,
  `trial_balance` only (1.0.0-draft). `console-finance-reports.openapi.yaml`
  lists legal entities, creates a report request (closed per-kind schema, no
  `company`, `legalEntityRef` required, `storeRef` reserved and refused with
  422 `store_not_attributed`), reads its status and typed failure, pages its
  stored snapshot (decimal-string amounts, ERPNext totals, `generatedAt`,
  `periodState`, versions, backlog at ack), reads the live posting backlog and
  downloads the snapshot as CSV, all behind `finance.read` with the
  non-disclosing 404. `erpnext-connector/finance-report-feed.yaml` is the
  Connector pull feed and the idempotent result report (snapshot, typed
  failure or `pending_in_erp` heartbeat). No runtime, route, migration or
  consumer change; runtimes are RT-1659 and RT-1661.
