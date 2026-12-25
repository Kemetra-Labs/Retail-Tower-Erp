### Added
- RTV-101: a till can name the cash it handed back for voided sales when it closes a shift
  (`cashVoidPayouts`, `cashVoidExceptions` in `closeShift`). The server records every line, lets one
  shift only claim a void, and shows managers what needs a look (`needs_review`, `voidCashToCheck`,
  `voidCashLines` in the shift-close reads). `POS_SHIFT_REFUND_CROSSCHECK_ENABLED` stays off; with it
  on, a payout that does not hold is 422 `void_payout_invalid`. `pos_contract_revision` is 6.
