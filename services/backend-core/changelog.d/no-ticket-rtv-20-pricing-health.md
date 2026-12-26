### Added
- RTV-20 `[GATED: contract]`: `pricing/pricing-health.yaml` 1.0.0-draft and its one route. The Console
  reads where each till of a Store stands on prices: applied, waiting, failed, stale, past a price change it has not applied, or with a clock
  problem. Nothing changes a price or a sale, and a tenant on legacy pricing gets no states.
