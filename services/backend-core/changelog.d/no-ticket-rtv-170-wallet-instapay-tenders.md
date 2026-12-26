### Added
- RTV-170 `[GATED: contract, migration]`: a sale can record a mobile wallet or InstaPay payment (`mobile_wallet`,
  `instapay`) with an optional short reference. Migration `0199`. Off until `POS_SALE_TRANSFER_TENDER_ENABLED=true`:
  until then the API refuses either with 400. Nothing connects to a payment provider.
