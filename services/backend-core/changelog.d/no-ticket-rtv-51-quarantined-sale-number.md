### Fixed
- **RTV-51: a till no longer stays blocked from the stock count cut until it is paired again.**
  A numbered sale refused before the sale handler (body validation 400, idempotency 409,
  device-path 403) never had its `deviceSeq` recorded, so the till's sequence window kept a
  gap for good. `posQuarantineSale` now records the number the uploaded body carries, in the
  same transaction as the quarantine item. The cut still waits while that item is open
  (RTV-33). A number from an earlier pairing is not recorded. The till sends the number from
  its matching build. **Deploy this Backend-Core before that till build:** an older one ignores
  the number, or does not block on the open item. No OpenAPI, migration or dependency change.
