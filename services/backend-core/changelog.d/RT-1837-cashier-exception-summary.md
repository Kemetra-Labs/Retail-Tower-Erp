### Added
- RT-1837 `[GATED: contract]`, owner-delegated decisions on RT-1837 (sample floor
  30 received sales, peer reference = the store median, no ranking or scoring of
  people, no AI; attribution per comment 20479):
  `consoleGetCashierExceptionSummary`
  (`GET /api/v1/cashier-exceptions/summary`, new contract
  `console-cashier-exceptions.openapi.yaml` `1.0.0-draft`). Per store x operator
  (user ids only): received sales (voided excluded), voids (by requester),
  returns processed, discounted sales and manual discount lines, granted manager
  approvals (audit trail, recovery excluded), forced closes (by the opening
  cashier) and counted closes with variance and absolute variance per currency;
  each rate with its numerator and denominator, `null` below the floor, and the
  store median over eligible operators, all in one SQL snapshot in `numeric`.
  Range up to 92 business days, paged by store and operator, `received_only`
  with gaps stated on every read (`unsynced_till_facts`,
  `manual_discounts_provenance`, `manager_approvals_provenance`: a zero
  discount or approval count may be unrecorded by older tills). Same auth, store scope and non-disclosing 404 as
  `consoleGetSalesSummary`; audit `cashier_exceptions.summary_read`; console
  rate-limit class `expensiveRead`. No migration, no stored score.
- RT-1837: `consoleListSales` gains the optional `operator_user_id` filter
  (`console-sales.openapi.yaml` `1.5.0-draft`, additive), bound into the cursor;
  the store scope is unchanged. The drill-down of the exception summary.
