### Added
- RTV-127 `[GATED: contract]`: a business with receipts or unpaid supplier invoices from before its books start date can
  open its books. The opening carries what is left of each older invoice and the value received and not billed, the new
  `consoleGetOlderPurchases` lists them, and a file that does not match is refused. A business with nothing to open says
  so (`nothingToOpen`). After the opening, documents dated before the start are refused, except the invoice of an older
  receipt. Everything stays switched off.
- RTV-127: with purchase posting off, a bill or a payment on a purchase from before the start is refused once it could no longer reach ERPNext.
