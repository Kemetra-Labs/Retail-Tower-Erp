### Changed
- RTV-70 `[GATED: contract, migration]`: a time zone changed after a stock count is approved
  must not give ERPNext wrong stock. Backend-Core's part: the approval keeps the ERPNext site's zone
  (migration `0173_count_approved_zone`) and the feed sends it as `siteTimezone`
  (`erpnext-connector/posting-feed.yaml` 1.23.0-draft), for the Connector to date the count in.
  The protection starts only with the Connector release that reads the field and posts nothing
  once the site uses another zone; the session then says so in
  `postingRefusal` (`inventory/inventory.yaml` 1.37.0-draft).
- RTV-70: the time zone of a store cannot change for 26 hours after a stock count of it was
  cut: 409 `stock_count_blocks_timezone_change`, and `stock_count_blocks_change_until` in the
  preview (`stores.openapi.yaml` 1.8.0-draft).
- Release order: any. An older Connector ignores the new field and works as before.
