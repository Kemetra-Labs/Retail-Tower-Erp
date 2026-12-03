### Changed

- RT-1692: `erpnext-connector/posting-feed.yaml` 1.19.0-draft adopts the four purchase kinds on `PostingWorkItem` (`purchase_receipt`, `purchase_invoice`, `supplier_payment`, `purchase_return`), each with one optional body. Backend-Core does not emit them yet: only for a tenant whose Connector heartbeat lists all four, once RT-1691 activates it.
