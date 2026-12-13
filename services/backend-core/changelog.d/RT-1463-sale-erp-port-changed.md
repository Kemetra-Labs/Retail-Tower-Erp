### Changed
- RT-1463 (PR 5a of the catalog split): sales code reads the ERP posting tables through an inverted port, with no
  behaviour change.
  - `catalog/sales/sale-erp.port.ts` declares `SALE_ERP_PORT` (the posting state of a sale or of its reversal, and
    whether a tracking identity has an ERPNext edge map). The ERP posting side implements it
    (`catalog/erpnext-posting/sale-erp.adapter.ts`) and provides it from the `@Global` `SaleErpPortModule`, which only
    `app.module.ts` imports, as `TRANSFER_ERP_PORT` is provided.
  - Sale history (list, detail, reprint) and the Console sales list and detail no longer join
    `erpnext_posting_status`: the posting state of the page's sales, and of a void's reversal, is read through the
    port after the sale read and merged by source (no posting row reads null, order kept). No list filter or sort
    used the posting columns.
  - Capture classification no longer runs `EXISTS (... erpnext_tracking_map ...)`: it asks the port which of the found
    batch identities have an edge map.
  - `CaptureSaleInput` moves to `catalog/sales/sale-capture-input.ts` unchanged (re-exported from `sales.service.ts`),
    so `sales.service.ts` does not grow past its size limit.
