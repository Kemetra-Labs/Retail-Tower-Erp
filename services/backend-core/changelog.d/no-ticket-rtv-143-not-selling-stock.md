### Added
- RTV-143 `[GATED]`: `consoleListNotSellingStock`
  (`GET /api/v1/inventory/not-selling`, new contract
  `inventory/not-selling.yaml` `1.0.0-draft`), a read-only list of the
  (store, product) pairs that hold sellable stock and had no net sale in the
  last 60 complete store-local days or today, the longest waiting first. A pair needs
  sellable stock when the window started, a first stock record, a store and no arrival (supplier receipt, Transfer in,
  ERPNext manufacture, manual inbound entry) newer than the window, and a store that sold something
  else in it. Names for one piece are one unit (RTV-107); lines in another unit
  read `cannot_tell`; `soldLines` tells a product sold and fully returned from one
  never sold; a sale dated tomorrow counts; withdrawn products that
  hold stock are listed and labelled; every row carries the reorder list's
  `trust` and the lost demand of the window; stores that cannot be judged are
  named in `storesNotEvaluated`. It covers received sales only and suggests
  nothing. Same auth, store scope, non-disclosing 404 and rate-limit class
  (`expensiveRead`) as the reorder suggestions; not audited. No migration, no
  write, no ML, never ERPNext.
