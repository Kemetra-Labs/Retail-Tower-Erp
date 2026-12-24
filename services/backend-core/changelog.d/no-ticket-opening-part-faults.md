### Fixed
- RTV-89: an opening balance batch is cut into stock parts of at most 100 lines
  (it was 500), because ERPNext submits a larger Stock Reconciliation in a
  background job and the Connector then reported a correct part as
  `reconciliation_required`. Stock that needs more than 2,000 parts, and a
  journal of more than 100 rows, are refused (400). Replacing a batch now also offers again the waiting counts, transfers
  and purchases of every store the replaced batch held, not only sales.
