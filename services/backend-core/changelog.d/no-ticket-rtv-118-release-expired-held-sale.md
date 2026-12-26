### Added
- RTV-118 `[GATED: contract]`: a sale held from ERPNext because its batch was expired can be released by
  the owner once the expiry date is corrected in Retail Tower and in ERPNext (`reconciliation.yaml`
  1.12.0-draft: new `listExpiredHeldPostings`; `reResolvePosting` refuses with the reason until then).
  Credit notes of the sale follow it. A batch that really was expired stays held. No migration; nothing
  changes while tracked selling is off.
