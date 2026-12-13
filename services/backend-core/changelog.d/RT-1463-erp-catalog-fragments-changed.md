### Changed
- RT-1463 (PR 5b of the catalog split): the remaining ERP and catalog reads of another part's tables go through that
  part, with no behaviour change.
  - `tenant_products`: the ERP product-reconciliation backlog and the stock import's awaiting-row redrive compose the
    catalog fragment `tenantProductsRelationSql` (`catalog/product-sql.ts`; owner decision RT-1463 comment 18345) and
    stay one statement each. The stock import's Item -> product lookup reads the item map, then the product's
    tracking mode through `trackingModesOfProducts` (same result: a product the caller cannot see reads null).
    `purchaseProductFacts` moves from the ERP purchase posting port to `catalog/product-lookups.ts` (same export from
    `catalog/index.ts`).
  - Books cutover: `preCutoverSalesCount` moves to `catalog/sales/sale-counts.ts` (same export from
    `catalog/index.ts`), and the held-sales count joins the sales fragment `salesRelationSql`.
  - `isCalendarDate` moves to `common/calendar-date.ts`, so catalog's lost demand no longer imports sale-history
    internals (sale history re-exports it).
  - `sql-fragment-inventory.unit.spec.ts` lists the three new fragment uses.
