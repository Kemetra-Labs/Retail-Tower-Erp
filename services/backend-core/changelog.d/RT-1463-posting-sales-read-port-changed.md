### Changed
- RT-1463 (PR 4b of the catalog split): the ERP posting code reads sale tables through sales, with no behaviour change.
  - `buildWorkItem` reads the sale head, lines, reversal source, return lines, tenders, refund tenders and
    responsibilities through a sales read port (`catalog/sales/posting-reads.ts`, exported from `catalog/sales/index.ts`).
    The line read no longer joins the ERP resolution and item-map tables: the posting side reads those by sale line or
    product and merges them with LEFT JOIN semantics (order kept, a miss is null). The return promotion shares move to
    `catalog/sales/return-promotion-shares.ts`.
  - Repair eligibility (`allSaleLinesMapped`) reads the lines through the same port, then the item maps.
  - The feed page query and the operator resolution freeze stay one statement each and compose sales SQL fragments
    (`catalog/sales/posting-sql.ts`); their text is byte-identical (`posting-sql-frozen.unit.spec.ts`). A new
    `sql-fragment-inventory.unit.spec.ts` lists every cross-module fragment use, including the pre-existing
    `resolutionTrackingJoin` of `@data-pulse-2/db`, and fails on a change.
  - The posting equivalence guard compared every rebuilt work item and eligibility result with its frozen copy on a
    real database. The two `payer_account` mentions of the feed and the freeze moved with their SQL into
    `catalog/sales/posting-sql.ts`. This is a hand edit of the baseline: two `payer_account: 1` lines in the posting
    files become one `payer_account: 2` line in `posting-sql.ts`. The total stays 2, and the new line needs the
    owner's acknowledgement in the PR.
