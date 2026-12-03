### Removed
- RT-1550 `[GATED: contract]`: remove the legacy instant transfer
  `POST /api/inventory/v1/transfers` (`createStockTransfer`, deprecated since RT-1446),
  with `StockTransferService` and its schemas `CreateStockTransferCommand`, `StockTransfer`
  and `StockTransferConflict`. Inventory contract 1.24.0-draft. Stock moves between stores
  go through the shipment Transfer workflow only. History rows of the old path stay, and
  the transfer drift report still reads them.
