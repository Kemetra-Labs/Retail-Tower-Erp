### Added
- RTV-92: an ERPNext posting row can be closed without having failed (`closed_reason`, migration 0190, `[GATED]`): a
  part of an opening balance batch that was replaced, and later a document from before the day the books start. It is in
  no failure count, repair list or alert, a repair does not offer it again, and a late answer of the Connector does not
  open it; a document that answer names is kept. The Console sale reads gain the ERP state `before_books_start`
  (`console-sales` 1.6.0-draft, `console-sales-summary` 1.1.0-draft). Tills still read `unknown` for such a sale.
