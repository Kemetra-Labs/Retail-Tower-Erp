### Changed
- RTV-28: the limit starts at zero, so for a tenant that never chose one the manual movement route refuses every
  movement that takes stock out, and the immediate count refuses every count that lowers stock, with 409
  `adjustment_approval_required`. A count that lowers stock is also refused while some of the product's stock is not
  sellable or not in the primary location (409 `count_position_ambiguous`).
