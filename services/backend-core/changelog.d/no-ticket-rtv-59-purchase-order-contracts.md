### Added
- RTV-59 `[GATED: OpenAPI]`: contract for purchase orders in `console-purchasing.openapi.yaml` 1.2.0-draft.
  A store records what it ordered from a supplier, reads what is still on the way, receives against the
  order, and cancels or closes it. A tenant switch keeps it off by default. A goods receipt may name an
  order and its lines, and must confirm goods beyond what was ordered. Orders move no stock, create no debt
  and are not sent to ERPNext in this version. Contract only: no runtime, route, migration or consumer change.
