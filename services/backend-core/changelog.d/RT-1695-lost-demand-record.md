### Added
- RT-1695 `[GATED: OpenAPI, migration]` (decision record RT-1646, owner-approved; open questions at
  the record's defaults): the W1 lost-demand record. New contract `catalog/lost-demand.yaml`
  1.0.0-draft with `posCaptureLostDemand` (`POST /api/pos/v1/catalog/lost-demand`, the POS
  operator envelope, `Idempotency-Key` = `client_event_id`) and `consoleGetLostDemandSummary`
  (`GET /api/v1/catalog/lost-demand/summary`, owner, tenant_admin and store_manager, counts only,
  `completeness: received_only`). Migration `0151_lost_demand_events`: an append-only FORCE RLS
  table with a durable `(tenant, store, client_event_id)` key; run
  `docs/operations/sql/lost-demand-events-domain-grants.sql` in deploy step 2. The server screens
  the free-text description for personal data (422 `pii_suspected`, the value never logged or
  echoed), checks a product against the store's catalogue (422 `product_not_available`) and caps
  each store at 500 events per business day (429 `daily_cap_reached`). Nothing is written to the
  unknown-items queue. `PosOperatorAuthGuard` now publishes the verified terminal as
  `request.posDeviceId`, as the envelope sale guard does.
