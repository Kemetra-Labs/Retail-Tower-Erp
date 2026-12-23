### Added
- RTV-20 `[GATED: contract]`: the Console routes of `pricing/pricing-offline-settings.yaml`.
  An owner or admin reads and changes how long a till may keep selling on saved prices, per
  tenant; only the owner sets or clears a stricter Store override. The till's manifest resolves
  the same settings through the same code. The contract now says how to retry a publish whose
  answer was lost. No tenant's pricing changes.
