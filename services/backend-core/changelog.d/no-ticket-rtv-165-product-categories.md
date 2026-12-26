### Added
- RTV-165 `[GATED: contract]`: add, rename and retire product categories
  (`catalog/console-catalog.yaml` `1.5.0-draft`, additive):
  `consoleCreateCatalogCategory`, `consoleRenameCatalogCategory` and
  `consoleRetireCatalogCategory`, for `owner` / `tenant_admin` with access to
  every store. A category that a product (not retired), a live offer or an offer
  draft still names is not retired (409 `category_in_use`). No migration. Grant
  script `tenant-product-categories-domain-grants.sql` (domain role: SELECT,
  INSERT, UPDATE on `name` and `retired_at`) runs with every release.
