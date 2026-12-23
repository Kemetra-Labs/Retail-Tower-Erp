### Added
- RTV-20 `[GATED: contract]`: contract-only OpenAPI for the interim `pricing.offline`
  settings (`pricing/pricing-offline-settings.yaml`): a Console owner or admin reads
  and changes, per tenant and per Store, how long a till may keep selling on saved
  prices. A Store may only be stricter than its tenant, and only the owner changes it.
  No route is served yet, and no tenant's pricing changes.
