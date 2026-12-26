# Module boundaries (RT-1453, RT-1525)

`pnpm lint:module-boundaries` (run by `pnpm lint:eslint`, so by `bc/fast` and `backend-fast`) fails when a
module reaches into another module instead of asking it for a port. It scans every `apps/*/src` tree
(today `apps/api/src` and `apps/worker/src`; no app name is hard-coded).

- **Module** = a logical name: a top-level directory of `apps/api/src`, of `apps/worker/src`, or of both.
  Same-named directories in the two trees are ONE module (an import between them is a same-module import,
  and both may name the module's tables); a module that lives only in the worker tree may own tables
  (`sync-failure-alert`). Files directly in an app's `src` are that app's composition root.
  `module-map.json` is the one place that declares which module owns which table, which modules are shared
  (`common`, `observability`) and any extra public file. Moving a table or a module is a one-line edit
  there; a name that is a directory in neither tree fails the check.
- **Worker ports.** A worker repository names only its own module's tables in SQL. For anything else it
  imports the owning module's worker port (`apps/worker/src/<module>/index.ts`), which runs on the
  caller's client. The worked example is `sync-failure-alert.repository.ts`, through `tenants`, `catalog`,
  `stores`, `memberships`, `auth` and `audit` (RT-1525). The worker violations that existed when the
  scanner reached the worker are in `baseline.json` (owner-approved once, in RT-1525) and may only shrink.
  RT-1551 removed the ones that do not depend on the catalog owner (22 lines); the catalog-family lines
  (`erpnext-*`, `sales`, `catalog-import`) wait for the catalog split (RT-1463).
- **Inverted port in the worker** (`OUTBOX_PENDING_ROWS`, RT-1551): `outbox` already imports `observability`,
  so the outbox gauge's read lives in `outbox/pending-by-event-type.ts` and the worker root binds it to a token
  that `observability` declares. Job names that `observability` reports come from each module's `index.ts`.
- **Public surface (the port convention):** another module may import only a module's root `index.ts`
  (the barrel with its ports), a root `*.module.ts` (Nest wiring) or a file listed in that module's
  `publicFiles`. Create an `index.ts` only for a module somebody needs a port from. A port that touches the
  database takes the **caller's `PoolClient`**, so the caller's transaction and RLS context stay in force and a
  preview and its write can share one evaluator.
- **Inverted port, when a direct import would cycle** (worked example: `STORE_PRICING_LIFECYCLE`, RT-1525).
  Pricing imports the stores port, so a Store write may not import Pricing (RT-1454). Stores declares what it
  needs instead: the interface and DI token live in `stores/store-pricing-lifecycle.port.ts`, exported from
  `stores/index.ts`. Pricing implements it (`pricing/store-lifecycle/`) and provides the token from a root
  `@Global()` module (`pricing/pricing-store-lifecycle.module.ts`) that only `app.module.ts` imports. The
  methods still take the caller's `PoolClient`, so the SQL stays in the owning module and runs in the caller's
  transaction. Not `common`: shared infrastructure never owns a module's tables.
- **Violations** are (1) a deep import of another module's internal file (type-only included) and
  (2) raw SQL naming another module's table after an UPPER-CASE `FROM|JOIN|INTO|UPDATE|TRUNCATE`.
  Drizzle table objects are not covered (`rulesdir/no-unscoped-tenant-query` polices tenant scope there).
- **`baseline.json` is shrink-only**, with an occurrence count per line (`file -> target`, `file :: table`),
  so a second violation in an already-baselined file also fails. A new line or a higher count fails; a line
  that no longer matches (or is counted fewer times) fails too: run `node tools/module-boundaries/check.mjs --update`
  in the PR that fixed it. `--update` refuses while any violation is new. Never add a line: build the port. A
  baseline edit that adds a line or raises a count needs the owner's approval in the PR. When a file moves,
  rename its keys by hand in the same PR (no count may rise).
- **Completeness (closed ownership, RT-1525):** every live migration table must be owned by exactly one
  module. "Live" means created by an up migration in `packages/db/drizzle`, minus a later `DROP TABLE`,
  with a later `ALTER TABLE ... RENAME TO` applied, in file order.
  - There is no `unownedTables` list; the key is rejected even when empty.
  - A table without an owner fails with exit 2 and a message that names the table, its migration and
    what to add.
  - A declared table that a migration dropped or renamed fails as stale, naming that migration.
  - `sharedTables` is an exception list of `{ "table", "reason", "approvedIn": "RT-<n>" }`. Adding an entry
    needs the owner's approval in the PR, the same rule as a baseline line.
- **Adding a table:** in the same PR as the migration, add one line to the owning module's `tables` in
  `module-map.json` (the module that will read and write it). Otherwise `lint:module-boundaries` fails.
  A migration-only PR selects `bc/fast` (the `migrations` tier of `tools/project-graph/graph.yaml`), so the
  check runs on it.
- **Known limits** (none occurs in the repo today): lower-case SQL keywords, concatenated or interpolated SQL
  (`${schema}.table`), a comma join's second table, `ALTER TABLE` / `LOCK TABLE`, `jest.mock` paths.
- **Capability map (RT-1857, RT 2.0 C1):** `capabilities` in `module-map.json` tags every module directory (table
  owners, table-less folders such as `ai`, `console-*` and `pos-*`, and the shared `common` and `observability`)
  with exactly one of the six families of the RT 2.0 blueprint (owner decision D4: Commerce, Supply Chain,
  Finance, Enterprise Management, Intelligence, Platform) and one capability name. The check fails (exit 2) on an
  untagged directory, a family outside the six, or a tag for a directory that no tree has. A new module directory
  gets its tag in the same PR. It is a map only: no import or SQL rule reads it. The listing under "Capability map" below is generated by
  `node tools/module-boundaries/check.mjs --capabilities`; a spec fails when it differs, so paste the new output
  there when a tag changes.
- Import cycles are a separate check (`tools/import-cycles`, RT-1454); this one reuses its scanner.

## Capability map (generated)

<!-- capability-listing:start -->
- **Commerce**
  - Catalog: `catalog`
  - Offers and vouchers: `offers`, `vouchers-admin`, `vouchers-pos`
  - Pricing: `pricing`
  - Sales: `console-sales`, `pos-approvers`, `sales`
  - Shifts and cash: `cash-variance-policy`, `console-force-actions`, `pos-shifts`, `shift-closes`
- **Supply Chain**
  - Inventory: `inventory`
  - Purchasing: `purchasing`
- **Finance**
  - ERP connection and provisioning: `connector`, `connector-health`, `erp-provisioning`
  - ERP posting and reconciliation: `books-cutover`, `erp-sync`, `sync-failure-alert`
  - Payer accounts: `settlement`
  - Tax settings: `tenant-vat-setting`
- **Enterprise Management**
  - Devices: `devices`, `pos-terminal-pairing`
  - People and roles: `cashier-suspensions`, `console-people`, `memberships`
  - Tenants and stores: `signups`, `store-receipt-details`, `stores`, `tenant-access-entitlement`, `tenant-branding`, `tenants`
- **Intelligence**
  - AI entitlements and usage: `ai-entitlements`, `ai-usage`
  - AI gateway and skills: `ai`
  - Exceptions and briefing: `morning-briefing`
- **Platform**
  - Audit: `audit`, `pos-audit-events`
  - Auth and tenancy: `auth`, `context`, `platform-support-sessions`, `pos-cashier-admissions`, `pos-operators`
  - Events and idempotency: `idempotency`, `outbox`
  - Observability and health: `console-system-status`, `console-telemetry`, `device-health`, `health`, `observability`, `pos-telemetry`
  - Operator tooling: `cli`
  - Releases: `pos-pilot-releases`
  - Request guards: `console-action-cap`, `console-rate-limit`, `preauth-rate-limit`
  - Shared infrastructure: `common`, `database`, `email`, `openapi`, `redis`
<!-- capability-listing:end -->
