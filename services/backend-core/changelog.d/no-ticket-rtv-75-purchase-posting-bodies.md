### Fixed
- RTV-75: goods receipts, supplier invoices and supplier returns are built for ERPNext as `posting-feed.yaml`
  says (`{doctype, name}` references, at most four decimals). The Connector would have refused them. While purchase
  posting is on, a unit cost with more than four decimals or an invoice total with more than two is refused with
  400 instead of being rounded. Purchase posting stays off for every tenant.
