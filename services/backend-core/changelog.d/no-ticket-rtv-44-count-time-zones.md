### Changed
- RTV-44 `[GATED: contract, migration]`: a stock count is possible only while the
  store and the ERPNext site keep the same local time. With a store on UTC and
  ERPNext on Cairo time, ERPNext ordered sales around midnight and the count wrongly
  and its stock ended wrong. Switching counts on, the Count Cut and the approval are
  refused until the zones match, and for 26 hours after either changed. The refusal
  names both zones, what to correct and, after a change, when counting is possible again.
- The Connector reports the ERPNext site's time zone on its heartbeat
  (`erpnext-connector/connector-health.yaml` 1.6.0-draft); until it does, counts stay
  off. Migration `0169_count_time_zones`; `inventory/inventory.yaml` 1.36.0-draft.
- Release order: deploy Backend-Core before the Connector, and do not roll Backend-Core
  back past this change while the new Connector runs: the older heartbeat body is
  strict and would refuse every beat.
