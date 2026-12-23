### Changed
- RTV-37 `[GATED: contract]`: a shop can count while it sells. The Count Cut no
  longer waits for the tills and the ERP import; the submit does, up to the last
  count. Counts are accepted only after the cut. A sale made between the cut and
  the count is part of the expected quantity, and ERPNext gets the quantity as of
  the cut. When the order is not certain the product is skipped with
  `count_line_movement_unclear` and can be counted again once
  its waiting sales are processed.
  `inventory/inventory.yaml` 1.31.0-draft. Sessions submitted before this version
  need a recount before approval. Do not run it beside an older API version.
