### Changed
- RTV-32 `[GATED: contract]`: a stock count now repairs ERPNext. Stock changed by
  hand in Retail Tower never reached ERPNext, and a count that agreed with Retail
  Tower sent nothing. Such a count is now sent, and the answer settles the hand
  movements together with the count. If ERPNext refuses it, or an earlier sale is
  still on its way, they stay owed and the next count takes them over.
- After approval a product, the Count Sessions off switch and store deletion wait
  only until ERPNext has answered or its retries ran out, not while a session is in `needs_attention`.
  A late sale can no longer be compensated once a later count covers its product.
  `inventory/inventory.yaml` 1.32.0-draft.
- Stock added by hand to a product ERPNext never held is now refused at a count
  that finds the same quantity (`count_up_without_valuation_history`): ERPNext has
  no cost for it.
- Not covered: goods received while purchase posting is off (RTV-31 slice 2a).
- For whoever works in ERPNext: when a count ran out of retries it may have left a
  Draft Stock Reconciliation. Never submit it after a newer count of the product.
