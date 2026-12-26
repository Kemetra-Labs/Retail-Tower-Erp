### Changed
- RTV-123 `[GATED]` (contract): a product's and a store override's tax
  category is stored as one of `standard`, `zero_rated`, `exempt`, `other`
  and `unclassified`. The Console writes, the product import and the create
  from an unknown item still take free text and convert it; unclear text
  (`0%` included) is left undecided, and an import never changes an existing
  product's category because of it. The product list gets a `tax_category`
  filter, and without a search it counts undecided and `other` products. No sale, posting or
  price changes; older stored text is left as it is.
