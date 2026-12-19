### Added
- RT-1485 (pricing bundle B): `CatalogSnapshotPage` gains the optional page-level
  `pricingAuthority` (`legacy` | `pricing`, contract `catalog/read-down.yaml` 1.2.0-draft),
  emitted on every snapshot page so a terminal can tell whether its replica was priced by the
  legacy catalogue or by Pricing (`cutover_in_progress` is served as `legacy`). It is not
  per-row and not on delta pages. The POS read-down client carries a known value through as
  diagnostics while ignoring an absent or unknown one; the POS contract pin and generated types
  re-pin to this contract in a follow-up once it is on `main` (RT-1407: a PIN describes one
  commit on `main`), before a server emitting the field reaches strict-validating terminals.
