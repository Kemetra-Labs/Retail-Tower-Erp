### Changed
- RTV-61 `[GATED]`: `consoleListReorderSuggestions`
  (`inventory/reorder-suggestions.yaml` `1.2.0-draft`) and
  `consoleListLowStock` (`inventory/low-stock.yaml` `1.1.0-draft`) carry
  `trust` on every row and `salesLowerStock` on the list, both additive. The
  rule is the one of RTV-54's explanation (`inventory/stock-trust`), now
  answered for a page of pairs at once, so a list and the explanation of the
  same product cannot disagree. In the reorder list a row that is not
  trusted reads `coverState` `unknown`, with no days of cover and no
  suggested quantity; it keeps the place its recorded figures give it, and
  the cursor is unchanged. Low stock keeps its bands, order and counts. Each
  list is read from one database snapshot. The methods of RTV-54 on
  `INVENTORY_SALES_HISTORY`, `INVENTORY_OPEN_QUARANTINE`,
  `INVENTORY_ERP_STOCK_GAPS` and `INVENTORY_PURCHASE_DATES` take many pairs.
  No migration, no index, no write, no model, never ERPNext.
