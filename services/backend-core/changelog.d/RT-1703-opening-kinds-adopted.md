### Changed
- RT-1703 `[GATED: contract]`, W10 RT-1684 slice I-b (owner decision RT-1684
  comment 19798: lab and synthetic tenants only): `erpnext-connector/posting-feed.yaml`
  1.21.0-draft ADOPTS the `opening_stock` and `opening_ledger` kinds on
  `PostingWorkItem`, each with one optional body (`openingStock`,
  `openingLedger`) and its provenance key pattern, and corrects the RT-1701
  note (refusal codes ride in the message under existing categories, opening
  invoices keep their own dates, the zero check runs before any write). The
  ERPNext Connector posts both kinds through ERPNext's own opening documents
  but does not advertise them yet, so Backend-Core still emits neither.
- RT-1703 review of RT-1701: `OpeningLedgerPosting.stockParts` allows 2000
  parts (the most a Console batch can produce), and
  `console-books-cutover.openapi.yaml` refuses a new batch while one is
  `submitted`, `posting` or `posted` (`409 books_cutover_already_posted`).
