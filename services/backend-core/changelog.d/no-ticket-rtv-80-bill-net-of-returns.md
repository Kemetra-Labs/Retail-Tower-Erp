### Changed
- RTV-80 `[GATED: contract]` (console-purchasing 1.6.0-draft): while purchase posting is on, a supplier invoice that bills
  receipts bills what was received less what was returned. A total that still includes the returned goods is 422
  `returned_goods_billed`; a receipt returned in full is not billable. Nothing changes while posting is off.
