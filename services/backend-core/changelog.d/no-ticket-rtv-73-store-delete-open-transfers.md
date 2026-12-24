### Fixed
- RTV-73 `[GATED: contract]`: a store can no longer be deleted while a stock transfer from or to it is
  unfinished (draft, approved, or with goods still on the way). The delete and its preview answer the new
  guard `store_has_open_transfer` with the count (`stores.openapi.yaml` 1.9.0-draft). Approving or
  dispatching a transfer of an already deleted store is refused; it can only be cancelled.
