### Added
- RTV-54 `[GATED]`: `consoleGetReorderExplanation`
  (`GET /api/v1/inventory/reorder-suggestions/{productId}/explanation?store_id=`,
  `inventory/reorder-suggestions.yaml` `1.1.0-draft`, additive). For one
  product at one store: whether the recorded stock can be trusted, with the
  first of eleven reasons when it cannot; days of cover only when it can; the
  pace of the last 7 days against the 21 before; the window's movements by
  kind; the last delivery; and what the records show about why it is running
  out. A figure is trusted only when the product was counted and every sale,
  void and return since is in it, so a shop whose sales do not lower stock no
  longer gets a cover figure here. Same auth, store scope, non-disclosing 404
  and rate-limit class (`expensiveRead`) as the list, whose figures it reuses.
  The rule lives in `inventory/stock-trust`. New inverted port
  `INVENTORY_ERP_STOCK_GAPS` (erp-sync implements it); one new method each on
  `INVENTORY_SALES_HISTORY` and `INVENTORY_OPEN_QUARANTINE`. No migration, no
  index, no write, no model, never ERPNext. The list is unchanged.
