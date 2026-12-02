### Added
- RT-1624 `[GATED: contract]`, owner decision RT-1545 comment 19193 (2026-11-28,
  Option B "Clean-Slate Strict Cutover"): the F-3 refund cross-check on
  `closeShift`. With the new deploy flag `POS_SHIFT_REFUND_CROSSCHECK_ENABLED`
  on, every claimed non-zero `recordReturn` return must be fully settled by
  settled refund executions bound to the closing shift (422
  `refund_ref_unsettled`, no legacy or pre-allocation exemption), and
  `cashRefundsTotal` must equal, in exact decimal, those executions plus the
  cash refund tenders of claimed credit-sale returns; a zero-total return counts
  0 (422 `cash_refunds_total_mismatch`). Checked after the existing refund-ref
  422s, never on a replay. The flag is off by default and read per request; off,
  the close is unchanged. Turn it on only after the POS F-5 close ordering
  (RT-1623) is on every till. `pos-shifts.openapi.yaml` 1.7.0-draft records the
  cutover (description text only); no migration.
