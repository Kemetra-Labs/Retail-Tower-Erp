### Added
- RTV-141 `[GATED: OpenAPI]` (pos-payments/vouchers 1.3.0-draft): `POST /api/pos/v1/vouchers/release`
  lets a paired till give back a voucher when it never learned whether the voucher was used. It names
  the intent token, needs no cashier, and answers `never_used` (the token is closed) or `reversed`. A
  voucher a sale pays with is refused. No till calls it yet, and vouchers stay off.
