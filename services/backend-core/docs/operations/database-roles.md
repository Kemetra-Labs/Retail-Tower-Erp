# Database runtime roles

Production uses five independent PostgreSQL credentials (the fifth, `SYNC_FAILURE_ALERT_DATABASE_URL`, only once the sync-failure alert is enabled).

| Environment variable | Purpose | Required posture |
| --- | --- | --- |
| `MIGRATION_DATABASE_URL` | One-shot schema migration | DDL-capable owner, `NOSUPERUSER NOCREATEROLE`; never injected into API or worker |
| `DATABASE_URL` | Tenant/domain runtime | Non-superuser, `NOBYPASSRLS`; tenant access only inside `runWithTenantContext`; no `UPDATE` or `DELETE` on `audit_events` (the worker's boot check enforces no `UPDATE` on `retention_marked_at`, RT-353); only column grants for `SELECT` and `INSERT` on `users`, never on `password_hash` (the API's boot check enforces it, RT-1249) |
| `AUTH_LOOKUP_DATABASE_URL` | Pre-tenant authentication/bootstrap | Distinct non-superuser role with only the table operations listed below |
| `AUDIT_RETENTION_DATABASE_URL` | The worker's audit retention sweep only | `audit_retention_worker`: non-superuser, `NOBYPASSRLS`, only `SELECT` and `UPDATE (retention_marked_at)` on `audit_events`, member of no role (RT-353) |
| `SYNC_FAILURE_ALERT_DATABASE_URL` | The worker's sync-failure alert sweep only; required in production once `SYNC_FAILURE_ALERT_ENABLED=true` | A role created from `sql/sync-failure-alert-role.sql`: non-superuser, `NOBYPASSRLS`, read-only on the failure state, write only on its own two alert tables and `INSERT` on `audit_events`, member of no role (RT-1556) |

The auth lookup credential exists because a device token, session, or bearer
token must be resolved before a tenant GUC can be established. It must not be
used by domain services.

A resolved device is accepted only while its tenant is active (RT-213). That
tenant-status read runs on the domain role, inside the device's own tenant
context, so the lookup role needs no grant on `tenants` and must not be given
one: with `BYPASSRLS` it would see every tenant row. The API refuses to boot if
the lookup role holds any privilege on `tenants` (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).

## Before the first migration: `audit_retention_worker`

Migration `0005_audit_retention_privileges` grants the audit-retention
privileges to the role `audit_retention_worker`, and creates it (as `NOLOGIN`)
only when it does not exist yet. Creating a role needs `CREATEROLE`, and the
migration owner does not have it: it keeps least privilege (RT-345), so it is
also not a superuser (a superuser bypasses the `CREATEROLE` check). So a
superuser (on managed PostgreSQL, the provider's admin user or any role with
`CREATEROLE`) creates the role **once per database cluster, before the first
`migrate up`**.

The worker's retention sweep connects as this role through
`AUDIT_RETENTION_DATABASE_URL` (RT-353), so it is created with `LOGIN`. In
`psql`, set its password with `\password`, which prompts and sends only a
hash, so the password never appears in a command, the shell history or the
server log:

```sql
CREATE ROLE audit_retention_worker LOGIN;
\password audit_retention_worker
```

Store the resulting `AUDIT_RETENTION_DATABASE_URL` in the secret manager, like
the other database URLs.

Without the role, the first `migrate up` stops at 0005 with `permission denied
to create role`; the earlier migrations stay applied, and re-running after
creating the role resumes at 0005. 0005 then issues its grants, as the owner of
`audit_events` and of the database. Do not grant the role anything else: the
worker refuses to boot if it holds any other privilege on `audit_events`
(`MAINTAIN` included, on PostgreSQL 17+) or is a member of any role, even
without `INHERIT` or `SET` (a conservative rule: such a membership could
otherwise reach more privileges through `SET ROLE`).

**Existing databases** (deployed before RT-353). Before upgrading:

1. Give the role `LOGIN` and a password, once. Run this as a superuser or, on
   managed PostgreSQL, as the admin user that created the role (from
   PostgreSQL 16, `CREATEROLE` alone is not enough: the user also needs
   `ADMIN OPTION` on the role, which the role's creator has):

   ```sql
   ALTER ROLE audit_retention_worker LOGIN;
   \password audit_retention_worker
   ```

2. Check that the domain role cannot mark retention. As the table owner:

   ```sql
   SELECT has_column_privilege('<domain role>', 'audit_events', 'retention_marked_at', 'UPDATE');
   ```

   If it returns `t` (typical when the role was given DML on every table),
   revoke it. The API only inserts audit rows, and the append-only triggers
   (0034) refuse every other update or delete anyway:

   ```sql
   REVOKE UPDATE, DELETE ON audit_events FROM <domain role>;
   ```

   Re-run the check. A `REVOKE` removes only grants made to that role
   directly: if the check still returns `t`, the privilege comes from
   `PUBLIC` or from a role the domain role inherits (see `\dp audit_events`
   and `\drg <domain role>` in `psql`), so revoke it there.

   Otherwise the worker refuses to boot, and with it audit fan-out, sale
   processing, the outbox drainer and email.

3. Set `AUDIT_RETENTION_DATABASE_URL` in the secret manager and in
   `deploy/prod.env`. Until it is set, `docker compose` refuses every command
   for this file (its interpolation requires the variable), and a worker
   started without it refuses to boot in production.

Rolling 0005 back (`0005_audit_retention_privileges.down.sql`) revokes the
grants on `audit_events` and `public` and then drops the role, in one
transaction. The revokes need the objects' owner and the drop needs
`CREATEROLE`, so neither the migration owner nor a managed-PostgreSQL admin
user can run it alone:

- `migrate down` uses `MIGRATION_DATABASE_URL`, so roll 0005 back only with a
  true superuser connection.
- On managed PostgreSQL without a superuser, rolling 0005 back is not
  supported: leave it applied. It only adds the retention role's grants (and
  the role, if it did not exist); roll back the migrations above it as usual.
- After 0005 is rolled back, the role no longer exists, so the production
  worker refuses to boot (its retention boot check cannot connect). Re-create
  the role with `LOGIN` and a new password before 0005 is applied again, and
  update the stored `AUDIT_RETENTION_DATABASE_URL`.
- Roles are cluster-wide but grants are per database: if another database in
  the cluster still grants privileges to the role, `DROP ROLE` fails until
  those grants are revoked.

## Before migration 0132: `pricing_projection_writer`

Migration `0132_pricing_authority_freeze` (RT-1485, spec 044 §6.2) freezes the
legacy price columns per tenant once its pricing authority leaves `legacy`. The
only way past the freeze is a database privilege: the `NOLOGIN` role
`pricing_projection_writer` owns the `SECURITY DEFINER` function
`pricing_reverse_project(...)`, and the freeze trigger lets a frozen write
through only when `current_user` is that role. No session variable is read, so
the runtime role cannot defeat the freeze with `set_config`.

The migration owner has no `CREATEROLE`, so a superuser (on managed PostgreSQL,
the provider's admin user) runs this **once per database cluster, before
`migrate up` reaches 0132**:

```sql
CREATE ROLE pricing_projection_writer NOLOGIN;
GRANT pricing_projection_writer TO <migration owner>;
```

`ALTER FUNCTION ... OWNER TO` also needs the new owner to hold `CREATE` on
schema `public`. 0132 grants it for those three statements and revokes it
again, which works when the migration owner owns schema `public` (it normally
does, as the database owner). If it does not, 0132 stops with a hint; the
superuser then also runs `GRANT CREATE ON SCHEMA public TO
pricing_projection_writer;` (0132 leaves a grant it did not make in place).

The membership lets the migration owner hand the role its functions (`ALTER
FUNCTION ... OWNER TO` needs it) and run `pricing_reverse_project` from the
rollback CLI (PR-16b). It adds no power: the migration owner owns the legacy
tables and could already disable their triggers. **No other role may be a
member** (with `INHERIT` or `SET`): 0132 refuses to run if one is, and the
domain, lookup and retention roles must never be granted it. The role must
stay `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS` and `NOCREATEROLE` (0132 checks).

`docs/operations/sql/release-prerequisites.sql` checks the role and the
migration owner's membership read-only before `migrate` (deploy/README.md Deploy
step 0; the lab deploy document's G-Prereq gate, RT-1603), so a missing role
stops a release before anything changes.

Without the role, `migrate up` stops at 0132 with `role pricing_projection_writer
does not exist`; earlier migrations stay applied, and re-running after the step
above resumes at 0132. Test databases migrate as a superuser, so 0132 creates
the role itself there.

0132's down migration does not drop the role (the migration owner could not
re-create it); it revokes the role's table privileges and leaves it owning
nothing.

## Boot-time verification

In production (or with `VERIFY_DATABASE_POOL_BOUNDARY=1`) both processes check
their credentials before serving and refuse to start on a violation.

Every check below first requires the URL to log in as the checked role itself
(`session_user = current_user`, RT-357). A URL that logs in as another role and
switches with `options=-c role=…` is refused, naming the variable: every other
check reads `current_user`, which would pass, while `RESET ROLE` would restore
the login's own privileges (a superuser, `BYPASSRLS`, or the migration owner).
Legitimate deployments never set a role option.

- **API, domain role:** it is not a superuser, does not have `BYPASSRLS`, is
  distinct from the lookup role, and holds every required table grant
  (RT-212, `DOMAIN_REQUIRED_GRANTS`). The required list starts with the tables
  whose grants are provisioned as a separate deploy step:
  - `cashier_admissions`: `SELECT`, `INSERT`, `UPDATE`
  - `cashier_admission_requests`: `SELECT`, `INSERT`, `UPDATE`, `DELETE`
  - `tenants`: `SELECT` (RT-213: POS device authentication reads the
    device's tenant status on this role)
  - `memberships`, `roles`: `SELECT` (RT-343: sign-in reads the user's
    memberships on this role, as `/context/me` does)
  - `shifts`: `SELECT`, `INSERT`, `UPDATE`; `shift_closes`,
    `shift_cash_movements`, `shift_refund_claims`: `SELECT`, `INSERT`
    (RT-17, migration 0036)
  - `erpnext_posting_resolution`: `SELECT`, `INSERT` (RT-330, migration 0037)
  - `sale_reprints`: `SELECT`, `INSERT` (RT-539, migration 0047)
  - `devices`: `UPDATE` (RT-365: the Console device revoke)
  - `pairing_codes`: `SELECT`, `INSERT`, `UPDATE` (RT-367: the Console
    pairing codes and the redemption)
  - `sale_responsibilities`: `SELECT`, `INSERT`; `payer_account`: `SELECT`,
    `INSERT`, `UPDATE` (RT-418, migration 0051)
  - `cash_variance_policy_revisions`, `shift_close_approver_checks`: `SELECT`,
    `INSERT` (RT-387, migration 0050)
  - `shift_forced_closes`: `SELECT`, `INSERT` (RT-742, migration 0070)

  This list is historical and no longer extended (RT-812). The full required
  set is assembled from the grants fragments in
  [`apps/api/src/auth/grants/`](../../apps/api/src/auth/grants/), and each
  fragment requires exactly the `GRANT`s of its deploy script (a test checks).
  A deploy that skips that grant step now fails to boot, and the error names
  each missing privilege and table, instead of starting healthy with those
  routes returning 500.

  RT-1249: the domain role also holds every required **column** grant
  (`DOMAIN_REQUIRED_COLUMN_GRANTS`, the `users` columns below), and holds no
  `SELECT`, `INSERT` or `UPDATE` on `users.password_hash`
  (`DOMAIN_FORBIDDEN_COLUMN_GRANTS`). A table-level grant, a grant to
  `PUBLIC`, an inherited role and any role the domain role is a member of,
  even without `INHERIT`, all count, as in the worker's retention check. The
  error names each column privilege. See
  [users.password_hash belongs to the lookup role](#userspassword_hash-belongs-to-the-lookup-role-rt-1249).
- **API, lookup role:** it is not a superuser, has `BYPASSRLS`, holds every
  grant listed below, and holds none of the forbidden grants (RT-143,
  `AUTH_LOOKUP_REQUIRED_GRANTS` / `AUTH_LOOKUP_FORBIDDEN_GRANTS`). The
  forbidden check covers every table privilege (`SELECT`, `INSERT`, `UPDATE`,
  `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER`) on the sales, receivables,
  cashier-admission, shift cash-up (RT-17), tenants (RT-213), inventory, audit,
  idempotency and outbox tables, and every privilege except `SELECT` on `memberships` and
  `store_access` (RT-212). The same boot check also refuses a column-level
  `SELECT`, `INSERT`, `UPDATE` or `REFERENCES` on any column of a forbidden
  table, limited to the privileges the entry lists (RT-1520; for example
  `GRANT SELECT (cells) ON catalog_import_rows`); a grant to `PUBLIC` or
  through an inherited role counts. The error names the table and column.
  For both the table and the column check, a privilege held by any role the
  lookup role is a member of counts too, even when the membership is not
  inherited (a `NOINHERIT` lookup role, or `GRANT … WITH INHERIT FALSE`),
  because `SET ROLE` still reaches it (RT-1559). The error then adds the role
  path, for example `sales via role path auth_lookup -> some_role`. The
  required grants must be held without `SET ROLE`, so they do not follow
  memberships. `TRUNCATE` matters most: it is not subject to row security.

  All three lists are in `apps/api/src/auth/database-pools.ts`, with the
  domain role's column lists (RT-1249).
- **Worker, domain role:** its `DATABASE_URL` role is not a superuser and does
  not have `BYPASSRLS` (RT-143), and cannot `UPDATE`
  `audit_events.retention_marked_at` (RT-353). The retention decision record
  allows the API's role only to read and insert audit rows. The API shares
  this role but does not run this check itself: in production the worker's
  check covers it, because both use the same `DATABASE_URL`. A deployment
  that runs the API without this worker, or with a different `DATABASE_URL`,
  is not covered. As a conservative rule, the check also refuses a role
  that is a member, even without `INHERIT`, of any role that can mark
  retention. Such a membership can reach the privilege through `SET ROLE`
  unless it was granted `WITH SET FALSE` (PostgreSQL 16+); the check does not
  make that distinction.
- **Worker, audit retention role:** its `AUDIT_RETENTION_DATABASE_URL` login is
  the role itself (RT-353, the first such check), reaches
  the same database as `DATABASE_URL` (same name, OID and server), is a
  different role from `DATABASE_URL`, is not a superuser, does not have
  `BYPASSRLS`, holds `SELECT` and `UPDATE (retention_marked_at)` on
  `audit_events`, holds no other privilege on that table, and is a member of
  no role (RT-353). Its grants on other tables are not checked: grant it
  nothing else.

- **Worker, sync-failure alert role (RT-1556):** when
  `SYNC_FAILURE_ALERT_DATABASE_URL` is set, the same login, database and
  distinct-role checks as the retention role, then it must hold exactly the
  privileges of `SYNC_FAILURE_ALERT_ROLE_GRANTS`: `SELECT` on `tenants`,
  `stores`, `sales`, `erpnext_posting_status`, `books_start_dates`,
  `memberships`, `roles`, `store_access` and `audit_events`; `INSERT` on
  `audit_events`; `SELECT`, `INSERT` and `UPDATE` on
  `sync_failure_alert_windows` and `sync_failure_alert_deliveries`; and column
  `SELECT` on `users (id, email, deleted_at)`, `books_cutover_batches (id,
  tenant_id, replaces_batch_id)`, `books_cutover_parts (tenant_id, batch_id,
  kind, posting_status_id)`, `devices (id, tenant_id, store_id, label,
  revoked_at, retired_at, last_seen_at)` and `device_health (device_id,
  tenant_id, last_seen_at, source_clock_at, sale_queue_pending,
  sale_queue_oldest_pending_at)` (RTV-153). Any other privilege on any table, view or sequence outside the
  system schemas (a write on a posting, reconciliation or sale table, any
  `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER`, a table-level `SELECT` on
  `users`) fails boot, as does a role membership. The check runs in production
  and with `VERIFY_DATABASE_POOL_BOUNDARY=1`, and only when the URL is set.

  The worker checks are in `apps/worker/src/database-role-verifier.ts`.

Provision the lookup login outside migrations because login credentials belong
to the deployment environment. A template with the exact grants and a verify
query is in [`sql/auth-lookup-role.sql`](sql/auth-lookup-role.sql); it holds no
password. Grant only the operations required by the auth boundary:

- `users`: `SELECT`, `UPDATE`
- `sessions`: `SELECT`, `INSERT`, `UPDATE`
- `auth_tokens`: `SELECT`, `INSERT`, `UPDATE`
- `devices`: `SELECT`
- `stores`: `SELECT` (resolve a supplied store id to its tenant before RLS)
- `external_identity_links`: `SELECT`
- `connector_registration`: `SELECT` (connector-token bootstrap only)
- `pairing_codes`: `SELECT` (anonymous pairing-code bootstrap only; every
  other privilege is forbidden and fails boot, RT-367)

Tables protected by `FORCE ROW LEVEL SECURITY` require the lookup login to have
`BYPASSRLS`; the restricted table grants above are therefore the primary
privilege boundary for that credential. Never grant it access to sales,
receivables, inventory, audit, membership mutation, idempotency, or outbox
tables. The domain role remains `NOBYPASSRLS` and is the only pool injected into
tenant/domain services.

## Domain-role grants for new tables

Runtime grants are provisioned outside migrations, so a migration that adds a
table the domain role must use needs a matching grant step at deploy time.

**From RT-812, a new grant step adds only its own files** (no section here, no
README or bundle edit; see `CONTRIBUTING.md`):

- `docs/operations/sql/<slug>-domain-grants.sql`, carrying the line
  `-- deploy: every-release`. Its header documents the tables, the privileges
  and why, and what must never be granted. That header is the documentation
  for the grant step; the per-migration sections below are frozen history.
  `deploy/apply-domain-grants.sh` (step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy)) applies every marked
  script in name order, and `deploy/apply-domain-grants.sh --list` prints the
  current set. `release-bundle.sh` ships the same set.
- `apps/api/src/auth/grants/<slug>.grants.ts`, naming the script. Its
  `domainRequired` must equal the script's `GRANT`s, so the API refuses to boot
  without them. It also lists the new tables in `lookupForbidden`, or in
  `lookupAllowed` with a written reason. Column grants
  (`GRANT SELECT (a, b) ON t TO :"domain_role";`, one privilege per statement)
  go in the optional `domainRequiredColumns` instead (RT-1249). Never grant a
  table-level privilege on `users`.

A script without the marker, such as the owner-gated
`ai-entitlements-domain-grants.sql` and `support-access-domain-grants.sql`, is
never run by step 2.

- **Migration `0035_cashier_admissions` (RT-113 BC2).** Run
  [`sql/cashier-admissions-domain-grants.sql`](sql/cashier-admissions-domain-grants.sql)
  after `migrate up` and before the API starts. That is step 2 of the deploy
  sequence in [`deploy/README.md`](../../deploy/README.md#deploy).
  `-v domain_role=<role>` is required. It grants the domain role:
  - `cashier_admissions`: `SELECT`, `INSERT`, `UPDATE`
  - `cashier_admission_requests`: `SELECT`, `INSERT`, `UPDATE`, `DELETE`
  - `tenants`: `SELECT` (RT-213). Every device-authenticated POS request
    reads its tenant's status on the domain role; without this grant every
    till would be refused at once, so the API refuses to boot instead.

  The script runs with `ON_ERROR_STOP` and exits non-zero if a grant fails or
  if the verification finds a missing grant. Without these grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`, see
  [Boot-time verification](#boot-time-verification)).

  The auth lookup role must hold no privilege on either table, nor on
  `tenants` (RT-213). The API refuses to boot if it holds any table privilege
  on one, `TRUNCATE`, `REFERENCES` and `TRIGGER` included. The script runs
  the same check at deploy time when given `-v lookup_role=<role>`;
  `deploy/apply-domain-grants.sh` passes it from `LOOKUP_DB_ROLE` on every
  release (RT-1558).

- **Migration `0036_shift_cash_up` (RT-17).** Run
  [`sql/shift-cash-up-domain-grants.sql`](sql/shift-cash-up-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role:
  - `shifts`: `SELECT`, `INSERT`, `UPDATE`. `UPDATE` is needed because a
    close moves the shift to closed, an open may adopt the audit-ingest row
    of the same shift, and the 0036 triggers lock the shift row
    `FOR SHARE` / `FOR UPDATE`, which requires `UPDATE`. No `DELETE`: a
    cash-up shift is never deleted.
  - `shift_closes`, `shift_cash_movements`, `shift_refund_claims`: `SELECT`,
    `INSERT`. They are append-only for every role.

  It runs with `ON_ERROR_STOP` and exits non-zero if a grant fails or the
  verification finds a missing grant. Without these grants the API refuses
  to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on any of the four tables (`AUTH_LOOKUP_FORBIDDEN_GRANTS`); the
  release wrapper passes `-v lookup_role=<role>` (RT-1558), so the same check
  runs at deploy time.

- **Migration `0037_erpnext_posting_resolution` (RT-330).** Run
  [`sql/erpnext-posting-resolution-domain-grants.sql`](sql/erpnext-posting-resolution-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` on
  `erpnext_posting_resolution`, which is append-only for every role (a
  correction is a new `resolution_version`). The worker freezes each posting
  intent's resolution with it, and the connector feed and posting repair read
  it. Without the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`).
  After the new release is up, deploy step 4 runs
  [`sql/erpnext-posting-resolution-catchup.sql`](sql/erpnext-posting-resolution-catchup.sql)
  as the migration owner: it re-runs the idempotent 0038 backfill to freeze
  any intent the previous release's worker or repair wrote during the
  migration.

- **Migration `0042_inventory_effects_journal` (RT-425).** Run
  [`sql/inventory-effect-integration-domain-grants.sql`](sql/inventory-effect-integration-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `inventory_effect_integration`, the mutable per-effect
  integration state (it has no `DELETE` policy; never grant `DELETE` or
  `TRUNCATE`). Every manual movement, transfer and count writes its effect's
  record with it, and the movement list reads it. Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold
  no privilege on it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). After the new release
  is up, deploy step 4 runs
  [`sql/inventory-effect-integration-catchup.sql`](sql/inventory-effect-integration-catchup.sql)
  as the migration owner: it re-runs the idempotent 0043 backfill to record
  `not_posted` for any movement the previous release wrote during the
  migration.

- **Migration `0044_stock_locations_position_grain` (RT-432).** Run
  [`sql/stock-locations-domain-grants.sql`](sql/stock-locations-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `stock_locations`. Every manual movement, transfer and count resolves its
  effect's stock location with `SELECT`, and the movement list, on-hand and
  location list read it. `INSERT` is used only by the
  `stores_create_primary_location` trigger, which creates a store's primary
  location in the store's own transaction under the inserting role. The table
  has no `UPDATE` or `DELETE` policy and a location's identity is immutable;
  never grant `UPDATE`, `DELETE` or `TRUNCATE`. Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0044 makes a location and
  status mandatory on every new movement, so between step 1 and step 3 an
  inventory write from the previous release is rejected (nothing is written);
  there is no catch-up step. Run it in the maintenance window 0042 requires.

- **Accepting an invitation as a new user (RT-937, no migration).** Run
  [`sql/invitation-acceptance-domain-grants.sql`](sql/invitation-acceptance-domain-grants.sql)
  in the same step 2 of [`deploy/README.md`](../../deploy/README.md#deploy), with the
  same `-v domain_role=<role>`. It grants the domain role `INSERT` on
  `external_identity_links`, `memberships` and `store_access`, and `UPDATE` on
  `invitations`. (Until RT-1249 it also granted table-level `INSERT` on `users`.
  The new user's row now needs `INSERT` on four `users` columns only, from
  `users-columns-domain-grants.sql`.) Without them the API refuses to boot in production. The new-user
  path never updates or deletes a user or a link, so no other privilege is granted.
  The auth lookup role gets nothing new and must still hold no membership mutation.

- **Migration `0045_tracking_foundation` (RT-448).** Run
  [`sql/tracking-foundation-domain-grants.sql`](sql/tracking-foundation-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` on
  `tracking_identities`, which the tracking-identity list reads. Nothing writes
  identities or `erpnext_tracking_map` in this release; identity birth
  (RT-453) adds `INSERT` on both in the 0103 step below. Neither
  table has an `UPDATE` or `DELETE` policy; never grant `UPDATE`, `DELETE` or
  `TRUNCATE`. Without the grant the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  either table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). The Tracking Profile columns
  live on `tenant_products`, which the domain role already reads and writes.
  0045 needs no maintenance window: its new columns have defaults or are
  nullable, and the previous release keeps working.

- **Sign-in memberships (RT-343).** Run
  [`sql/signin-memberships-domain-grants.sql`](sql/signin-memberships-domain-grants.sql)
  in the same step 2, with the same `-v domain_role=<role>`. It grants the
  domain role `SELECT` on `memberships` and `roles`: sign-in reads the user's
  memberships on this role (as `/context/me` does). Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`) rather than failing every Console
  sign-in with 500.

- **Migration `0047_sale_history_capture` (RT-538 storage, RT-539 runtime).** Run
  [`sql/sale-reprints-domain-grants.sql`](sql/sale-reprints-domain-grants.sql)
  after `migrate up` (0047 and 0048) and before the API starts, in the same
  step 2 of [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `sale_reprints`, the append-only receipt reprint record: `recordSaleReprint`
  writes one row per reprint and reads the sale's rows for the next server copy
  number. The table has no `UPDATE` or `DELETE` policy; never grant `UPDATE`,
  `DELETE` or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on it
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). The new `sales.receipt_*` and
  `sale_lines.line_seq` columns live on tables the domain role already reads
  and writes.

- **Migration `0051_sale_responsibilities` (RT-418).** Run
  [`sql/sale-responsibilities-domain-grants.sql`](sql/sale-responsibilities-domain-grants.sql)
  after `migrate up` and before the API and worker start, in the same step 2
  of [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `sale_responsibilities` (part of the immutable sale fact: a credit capture
  writes it; the sale read and the posting feed and worker read it) and
  `SELECT`, `INSERT` and `UPDATE` on `payer_account` (the Console payer
  routes list, create and, from RT-572, update payers; a credit capture
  locks its payer row `FOR SHARE`, which also needs `UPDATE`). Never grant `UPDATE`, `DELETE` or `TRUNCATE` on
  `sale_responsibilities`, nor `DELETE` or `TRUNCATE` on `payer_account`.
  Without the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The
  auth lookup role must hold no privilege on `sale_responsibilities`
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). The new `sales.responsibility_count` and
  `erpnext_posting_resolution.payer_external_ref` columns live on tables the
  domain role already reads and writes.

- **Shift variance policy (RT-387, on migration `0050_shift_variance_policy`).**
  Run
  [`sql/shift-variance-policy-domain-grants.sql`](sql/shift-variance-policy-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `cash_variance_policy_revisions` (the Console publishes revisions; the POS
  policy read, the Console reads and the cash-up open's accept-and-flag check
  read them) and on `shift_close_approver_checks` (a close's approver verdict,
  written once after the commit and read back by the close replay and the
  admin shift-close reads). Both tables are append-only: never grant `UPDATE`,
  `DELETE` or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  either (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). The new `shifts.frozen_policy_*`
  and `shift_closes.approval_*` columns live on tables the domain role already
  reads and writes.

- **AI entitlements (RT-664, on migration `0055_ai_entitlements_usage`) —
  OWNER-GATED.** [`sql/ai-entitlements-domain-grants.sql`](sql/ai-entitlements-domain-grants.sql)
  grants the domain role `SELECT` on the three code-owned catalogue tables
  (`ai_plan_catalog`, `ai_plan_catalog_features`, `ai_plan_catalog_meters`;
  never `INSERT`: a catalogue version is a migration), `SELECT` and `INSERT`
  on `tenant_ai_entitlements` (platform-admin revisions), on
  `tenant_ai_feature_opt_outs` (the owner's opt-out chain) and on
  `ai_usage_ledger` (append-only: never `UPDATE`; the runtime serialises
  terminal writes and adjustments on advisory locks, not row locks), and
  `SELECT`, `INSERT` and `UPDATE` on `ai_usage_counters`. Never `DELETE` or
  `TRUNCATE` on any of them. The worker's reservation sweep uses the same
  grants. Unlike the scripts above, it is NOT part of the routine step 2: running it
  on any lab or live database is a separate owner decision (the owner chose
  this on 2026-10-20). Once the owner approves an environment, run it from a
  checkout of the release's commit (it is not in the release bundle), with the
  same `deploy/grants.env` and `-v domain_role` as step 2:
  `op run --env-file=deploy/grants.env -- sh -c 'psql -X -v domain_role="$DOMAIN_DB_ROLE" -f docs/operations/sql/ai-entitlements-domain-grants.sql'`.
  The tables are NOT in `DOMAIN_REQUIRED_GRANTS`, so the
  API boots without them. Until the script runs, the AI entitlement read and
  opt-out answer 503 `entitlement_unavailable`, and every AI gateway run
  fails closed with `entitlement_unavailable` and no provider call. The auth
  lookup role needs no privilege on any of them.

- **Migration `0054_sale_credit_reversals` (RT-577).** Run
  [`sql/sale-credit-reversals-domain-grants.sql`](sql/sale-credit-reversals-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `sale_credit_reversals` and `sale_credit_reversal_tenders` (a credit
  reversal writes them; its projection and replay read them) and on
  `sale_approval_uses` (the shared single-use ledger of approval ids: a
  cash-paying credit return writes its id and reads the ledger). All three are
  append-only: never grant `UPDATE`, `DELETE` or `TRUNCATE`. A void's ledger
  row is written by the `SECURITY DEFINER` trigger
  `sale_voids_record_approval_use`, so voids recorded between `migrate up` and
  the grants keep working. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  any of them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).

- **Migration `0072_inventory_safety` (RT-449).** Run
  [`sql/inventory-safety-domain-grants.sql`](sql/inventory-safety-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `tenant_inventory_safety_revisions` (every safety command
  upserts the tenant's revision; a trigger refuses any step back) and on
  `tracking_holds` (a release updates the hold; a trigger lets only the
  release be set, once); `SELECT` and `INSERT` on the append-only
  `inventory_safety_changes`, `inventory_recalls` and
  `tracking_identity_expiry_corrections`; and `UPDATE` on
  `tracking_identities` (the expiry correction; 0072's guard lets only
  `expiry_date` change, and only with its correction row written in the same
  transaction). Never grant `DELETE` or `TRUNCATE` on any of them. Without
  the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth
  lookup role must hold no privilege on the five new tables
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).

- **Migration `0067_refund_executions` (RT-787).** Run
  [`sql/refund-executions-domain-grants.sql`](sql/refund-executions-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `refund_executions` (a refund execution writes it; its replay, the return
  reads and the posting feed read it). Append-only: never grant `UPDATE`,
  `DELETE` or `TRUNCATE`. The new allocation columns on
  `sale_return_tenders` and `sale_returns.posting_deferred` are covered by
  those tables' existing grants. Without the grant the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).

- **Migration `0056_inventory_position_events` (RT-435).** Run
  [`sql/inventory-position-events-domain-grants.sql`](sql/inventory-position-events-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `inventory_position_events` (a status move or relocation writes its event
  record; a replay reads it back) and `SELECT`, `INSERT` and `UPDATE` on
  `tenant_inventory_settings` (the return landing policy is read and
  upserted). The event record is append-only: never grant `UPDATE`, `DELETE`
  or `TRUNCATE` on it; never grant `DELETE` or `TRUNCATE` on the settings.
  Without the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The
  auth lookup role must hold no privilege on either
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0056 needs no maintenance window: both
  tables are new and only the new routes use them.

- **Migration `0062_platform_support_sessions` (RT-414).** Run
  [`sql/platform-support-sessions-domain-grants.sql`](sql/platform-support-sessions-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `platform_support_sessions`: every platform-admin request into a
  tenant the admin is not a member of reads the support session, opening one
  inserts a row, and renewing or ending it updates the row (`FOR UPDATE`).
  Rows are never deleted: never grant `DELETE` or `TRUNCATE`. The table's only
  RLS policy admits the platform-admin GUC. Without the grants the API refuses
  to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0062 needs no maintenance
  window: the table is new.

- **Migration `0063_inventory_effects_activation` (RT-427).** Run
  [`sql/inventory-anchors-domain-grants.sql`](sql/inventory-anchors-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `inventory_anchors` and `inventory_anchor_lines`: activating sale effects for
  a tenant writes the Inventory Anchor of every store, and the comparison
  reads it. Both are append-only: never grant `UPDATE`, `DELETE` or
  `TRUNCATE`. The activation flag itself is two columns of
  `tenant_inventory_settings`, already granted by 0056. Without the grants the
  API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on either (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0063 needs no
  maintenance window: the tables are new and every tenant stays OFF.

- **Migration `0068_pos_device_health` (RT-327).** Run
  [`sql/pos-device-health-domain-grants.sql`](sql/pos-device-health-domain-grants.sql)
  after `migrate up` and BEFORE the API image that needs it is rolled, in the
  same step 2 of [`deploy/README.md`](../../deploy/README.md#deploy), with the
  same `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT`
  and `UPDATE` on `device_health` (every POS heartbeat upserts its device's row
  and the Console reads it) and on `pos_version_policy` (the heartbeat and the
  Console read it, the platform change creates and replaces it). Neither has a
  `DELETE` policy: never grant `DELETE` or `TRUNCATE`. Without the grants the
  API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on either (`AUTH_LOOKUP_FORBIDDEN_GRANTS`): it has
  `BYPASSRLS`. 0068 needs no maintenance window: both tables are new. Its down
  migration drops only these two tables and so discards the stored heartbeat
  telemetry and the version policy.

- **Migration `0148_device_event_seq` (RT-1636).** The same
  [`sql/pos-device-health-domain-grants.sql`](sql/pos-device-health-domain-grants.sql)
  (it runs on every release) also grants the domain role `SELECT` and `INSERT`
  on `device_event_seqs`: the POS sale, void and return routes record each
  event's per-device sequence number once Backend-Core settled it (a replay is
  `ON CONFLICT DO NOTHING`), and the Count Cut barrier counts them. Insert-once:
  never grant `UPDATE`, `DELETE` or `TRUNCATE`. Without the grant the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). The two new
  `device_health` columns need no grant.

- **Migration `0150_ai_preview_catalog` (RT-1641).** Needs no grant and no
  superuser step: it only inserts the catalogue version `ai_preview@1` (one
  feature, one meter) under the platform-admin GUC, as 0055 prescribes, and
  the domain role already reads the catalogue
  ([`sql/ai-entitlements-domain-grants.sql`](sql/ai-entitlements-domain-grants.sql)).
  It grants no tenant anything. Its down refuses (23503) while any
  entitlement revision names `ai_preview@1`. The lab-only
  `lab-fixtures ai-grant` command writes such a revision through the domain
  role, so it needs that grants file applied on the lab database.

- **Migration `0166_ai_preview_catalog_v2` (RTV-62).** Needs no grant and no superuser step, as 0150: it only
  inserts the catalogue version `ai_preview@2` (four Asks, one meter each). It grants no tenant anything. Its down
  refuses (23503) once any entitlement revision named `ai_preview@2`, a revoked one included. The `ai-plan`
  operator command writes such revisions through the domain role, so it needs the AI entitlement grants file above.
  Runbook: [`ai-switch-on.md`](ai-switch-on.md).

- **Migration `0184_ai_preview_catalog_v3` (RTV-74).** As `0166`: no grant and no superuser step. It inserts the
  catalogue version `ai_preview@3`, the four Asks of version 2 plus Ask about stock, and grants no tenant anything.
  Its down refuses (23503) once any entitlement revision named `ai_preview@3`. `ai-plan grant` uses this version from
  the same release on; a shop already on `ai_preview@2` keeps it until a new grant.

- **Migration `0151_lost_demand_events` (RT-1695).** Run
  [`sql/lost-demand-events-domain-grants.sql`](sql/lost-demand-events-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `lost_demand_events`: `posCaptureLostDemand` inserts one event per cashier
  action and the Console summary counts them. Append-only: never grant
  `UPDATE`, `DELETE` or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0151 creates one new, empty table
  and needs no maintenance window; its foreign keys run under `lock_timeout`
  2s. Its down migration refuses while any event exists.

- **Migrations `0152_ai_operator_sessions` (RT-1699) and `0160_ai_operator_sessions_mint_key` (RT-1700).** Run
  [`sql/ai-operator-sessions-domain-grants.sql`](sql/ai-operator-sessions-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `ai_operator_sessions`: `posMintCashierAiSession` inserts a
  session (and re-issues its token on an idempotent replay),
  `posEndCashierAiSession` and the per-call live check of
  `AiOperatorAuthGuard` end it. Rows are ended, never removed: never grant
  `DELETE` or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0152 creates one new, empty
  table; 0160 adds one nullable column and one partial index to it. Neither
  needs a maintenance window; both run under `lock_timeout` 2s.

- **Migrations `0154_purchasing` and `0155_purchase_posting_unique_idx` (RT-1691).** Run
  [`sql/purchasing-domain-grants.sql`](sql/purchasing-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `tenant_purchasing_settings`, `suppliers`, `goods_receipts`,
  `goods_receipt_lines`, `supplier_invoices`, `supplier_invoice_lines`,
  `supplier_payments`, `supplier_returns` and `supplier_return_lines`, and
  `SELECT` and `INSERT` on `supplier_payment_allocations`. The documents are
  append-only facts; `UPDATE` serves only their derived columns (a receipt's
  billing link, a line's returned quantity, an invoice's paid amount, the
  frozen ERP references and the posting link). Never grant `DELETE` or
  `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  these tables (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0154 creates ten empty tables
  and swaps CHECK constraints on `erpnext_posting_status` and
  `stock_movements` (added `NOT VALID` under `lock_timeout` 5s, then validated
  in a second transaction under `SHARE UPDATE EXCLUSIVE`); it needs no
  maintenance window. 0155 builds one partial unique index `CONCURRENTLY`. The
  down migration of 0154 refuses while any supplier, purchase posting row or
  purchase stock movement exists.

- **Migration `0192_erpnext_item_setup` (RTV-147).** Run
  [`sql/item-setup-domain-grants.sql`](sql/item-setup-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `erpnext_item_setup_settings`, `erpnext_item_setup_requests` and
  `erpnext_item_setup_products`, and `DELETE` on the requests (looks older than
  30 days are pruned). Never grant `TRUNCATE`. Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on these tables (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0192 creates three
  empty tables and widens one check on `erpnext_item_map`, under `lock_timeout`
  5s. Its down migration refuses while a link with the source `created` or a
  `create` request exists. Only a transaction with `app.is_platform_admin` may
  write the setting `create`.

- **Migration `0165_supplier_balance` (RTV-42).** Run
  [`sql/supplier-balance-domain-grants.sql`](sql/supplier-balance-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT`,
  `UPDATE` and `DELETE` on `erpnext_supplier_balance_requests` (closed requests
  are deleted after a week), `SELECT`, `INSERT` and `DELETE` on
  `erpnext_supplier_balance_documents` and `erpnext_supplier_balance_totals`
  (each reading replaces the last one whole), and `SELECT` and `INSERT` on
  `erpnext_posting_waits` and `supplier_payment_credits`. Never grant
  `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  these tables (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0165 creates five empty tables
  and one index on `supplier_returns` under `lock_timeout` 5s; it needs no
  maintenance window. Its down migration refuses while a payment used supplier
  credit or a posting still waits for another one.

- **Migration `0168_purchase_orders` (RTV-59).** Run
  [`sql/purchase-orders-domain-grants.sql`](sql/purchase-orders-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `purchase_orders` and `purchase_order_lines`. Never grant `DELETE`
  or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  these tables (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0168 creates two empty tables
  and adds columns to `tenant_purchasing_settings`, `goods_receipts` and
  `goods_receipt_lines` under `lock_timeout` 5s; it needs no maintenance window.
  Its down migration refuses while a purchase order exists.

- **Migrations `0186_drawer_cash_posting` and `0187_drawer_cash_posting_unique_idx` (RTV-111).** Run
  [`sql/drawer-cash-domain-grants.sql`](sql/drawer-cash-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `tenant_drawer_cash_settings`. Never grant `DELETE` or `TRUNCATE`.
  Without the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The
  auth lookup role must hold no privilege on the table
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0186 adds nullable columns to
  `shifts`, `shift_cash_movements` and `shift_closes`, and a trigger to the last
  two, one table at a time under `lock_timeout` 2s: reads and writes of that
  table can wait up to 2 seconds per step. It then swaps two CHECK constraints of
  `erpnext_posting_status` (added `NOT VALID`, then validated) under
  `lock_timeout` 5s: sales and the posting feed can wait up to 5 seconds. If a
  step fails, the ones before it stay, so run it again at a quiet moment. Once a shop's shifts post, an API older
  than 0186 is refused when it records a movement or a difference on such a shift
  (55000): the till keeps the fact and tries again, and its later shift facts
  wait behind it. A shift OPENED by such an API is not protected: none of its
  drawer cash is ever sent, and nothing reports it. So roll the API back only as
  far as a version that knows 0186. 0187 builds one partial unique index
  `CONCURRENTLY`. The down migration of 0186 refuses while any shift that posts
  its drawer cash, or any drawer cash posting row, exists. The down migration of 0187
  runs first and has no such guard: if 0186 then refuses, run `migrate up` at once,
  because without the index every new drawer cash fact fails.

- **Migration `0197_stock_write_off_posting` (RTV-32).** Run
  [`sql/write-off-posting-domain-grants.sql`](sql/write-off-posting-domain-grants.sql)
  after `migrate up` and before the API starts, with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `tenant_write_off_posting_settings` and `SELECT` and `INSERT` on
  `write_off_postings`. It creates the two tables and swaps two CHECK
  constraints of `erpnext_posting_status` under `lock_timeout` 5s. Its down
  migration refuses while a write-off posting exists.

- **Migration `0179_books_start_dates` (RTV-81).** Run the same
  [`sql/books-cutover-domain-grants.sql`](sql/books-cutover-domain-grants.sql)
  after `migrate up` and before the API starts. It also grants the domain role
  `SELECT` and `INSERT` on `books_start_dates` (append-only: never `UPDATE`,
  `DELETE` or `TRUNCATE`). Without the grants the API refuses to boot. The auth
  lookup role must hold no privilege on the table. 0179 creates one empty table
  and needs no maintenance window. Its down migration refuses while a start date
  exists.

- **Migrations `0158_books_cutover` and `0159_opening_posting_unique_idx` (RT-1702).** Run
  [`sql/books-cutover-domain-grants.sql`](sql/books-cutover-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `books_cutover_batches` and `books_cutover_parts` (append-only: never `UPDATE`,
  `DELETE` or `TRUNCATE`). The opening posting rows use the existing grants of
  `erpnext_posting_status`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  either table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0158 creates two empty tables and
  swaps three CHECK constraints of `erpnext_posting_status` (added `NOT VALID`,
  validated in a second transaction under `SHARE UPDATE EXCLUSIVE`); it needs no
  maintenance window. 0159 builds one partial unique index `CONCURRENTLY`. The
  down migration of 0158 refuses while any batch or opening posting row exists.

- **Migrations `0156_tenant_vat_setting` and `0157_vat_apply_open_idx` (RT-1694).** Run
  [`sql/tenant-vat-setting-domain-grants.sql`](sql/tenant-vat-setting-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `tenant_vat_setting_revisions` (append-only: never `UPDATE`, `DELETE` or
  `TRUNCATE`). The new `vat_registered` and `vat_revision_id` columns of
  `erp_provisioning_request` use that table's existing grants. Without the grants
  the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0156 creates
  one empty table and swaps two CHECK constraints and adds a foreign key on
  `erp_provisioning_request` (added `NOT VALID` under `lock_timeout` 2s, each
  validated in its own transaction under `SHARE UPDATE EXCLUSIVE`); it needs no
  maintenance window. 0157 builds one partial unique index `CONCURRENTLY`. The
  down migration of 0156 refuses while any revision or any request carrying a
  VAT value exists.

- **Migration `0070_shift_forced_closes` (RT-742).** Run
  [`sql/shift-forced-closes-domain-grants.sql`](sql/shift-forced-closes-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `shift_forced_closes`: `forceCloseShift` records a manager's not-counted
  force close, and `closeShift` and the cash-up open re-delivery read whether
  a shift was force-closed. Append-only: never grant `UPDATE`, `DELETE` or
  `TRUNCATE`. The 0070 UNIQUEs on `shifts` and `devices` need no grant.
  Without the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The
  auth lookup role must hold no privilege on it
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0070 holds `shifts` and `devices` for its
  two UNIQUE builds (well under a second at pilot volume); run it with no POS
  sync in flight.

- **Migration `0185_shift_void_cash` (RTV-101).** Run
  [`sql/shift-void-cash-domain-grants.sql`](sql/shift-void-cash-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `shift_void_claims` and `shift_void_lines`: `closeShift` records the cash of
  voided sales, and the admin shift-close reads show it. Append-only: never
  grant `UPDATE`, `DELETE` or `TRUNCATE`. The new
  `shift_closes.void_cash_reported` column is covered by the table's grants.
  Without the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The
  auth lookup role must hold no privilege on either
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). The down migration refuses while any close
  reported its void cash.

- **Migration `0078_product_stock_levels` (RT-1066).** Run
  [`sql/product-stock-levels-domain-grants.sql`](sql/product-stock-levels-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `product_stock_levels`: the console stock-levels read and writes
  (`/api/v1/catalog/products/{productId}/stock-levels…`) create a level by
  `INSERT` and replace or retire it by `UPDATE`. No `DELETE` policy: never
  grant `DELETE` or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0078 creates a new, empty table (no
  backfill) and needs no maintenance window. Its down migration refuses while
  any level is stored.

- **Migration `0087_tracked_line_validations` (RT-451 S2).** Run
  [`sql/tracked-line-validations-domain-grants.sql`](sql/tracked-line-validations-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `tracked_line_validations`: every POS Tracked Line Validation
  (`POST /api/pos/v1/tracked-line-validations`) appends one record, accepted
  or refused. No `UPDATE` or `DELETE` policy (append-only): never grant
  `UPDATE`, `DELETE` or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0087 creates a new, empty table (no
  backfill) and needs no maintenance window. Its down migration refuses while
  any record is stored.

- **Migration `0089_sale_capture_tracking` (RT-451 S3).** Run
  [`sql/sale-line-findings-domain-grants.sql`](sql/sale-line-findings-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `sale_line_findings` (sale capture appends the G7-9 row-2 and row-3
  findings; `GET /api/inventory/v1/safety/sale-line-findings` reads them) and
  `SELECT` on `erpnext_tracking_map` (capture checks whether an identity has an
  ERP edge-map row). No `UPDATE` or `DELETE` policy on the findings
  (append-only), and nothing in the API writes the edge map: never grant
  `UPDATE`, `DELETE` or `TRUNCATE`, nor `INSERT` on the edge map. Without the
  grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup
  role must hold no privilege on either table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).
  0089 adds nullable columns to `sales` and `sale_lines` (no rewrite, no
  backfill) and creates one empty table; it needs no maintenance window. Its
  down migration refuses while any tracked sale data is stored.

- **Migration `0091_vouchers` (RT-1107).** Run
  [`sql/vouchers-domain-grants.sql`](sql/vouchers-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and
  `INSERT` on `vouchers`, column-level `UPDATE` on `vouchers (status,
  cancelled_at, cancelled_by_user_id)` only (issue inserts; cancel is a
  conditional `UPDATE` of those columns; the boot check reads it from
  `domainRequiredColumns`) and `SELECT` and `INSERT` on `voucher_eligible_stores` (fixed at
  issue). No `DELETE` policy on either: never grant `DELETE` or `TRUNCATE`, nor
  `UPDATE` on the eligible stores. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  either table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0091 creates two new, empty
  tables (no backfill) and needs no maintenance window. Its down migration
  refuses while any voucher is stored.

- **Migration `0092_voucher_redemptions` (RT-1111).** Run
  [`sql/voucher-redemptions-domain-grants.sql`](sql/voucher-redemptions-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `voucher_redemption_intents` and `voucher_redemptions`, plus column-level
  `UPDATE` only: `voucher_redemption_intents (consumed_at)` (redeem consumes
  the intent; a release closes it) and `voucher_redemptions (reversed_at, reversed_by_device_id)`
  (reverse). The boot check reads the columns from `domainRequiredColumns`. No
  `DELETE` policy on either table: never grant `DELETE` or `TRUNCATE`, nor a
  wider `UPDATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  either table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0092 creates two new, empty
  tables (no backfill) and needs no maintenance window. Its down migration
  refuses while any intent or redemption is stored.

- **Migration `0093_sale_quarantine_items` (RT-1312 Phase 3(b)).** Run
  [`sql/sale-quarantine-items-domain-grants.sql`](sql/sale-quarantine-items-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `sale_quarantine_items`, plus column-level `UPDATE` only on the mutable
  columns: the upload conflict count, the state with its resolution, sale,
  repair and write-off columns, and the body with its purge time. The
  provenance, the till's claim, the facts digest, the summary and the scope
  are written once. The boot check reads the columns from
  `domainRequiredColumns`. No `DELETE` policy: never grant `DELETE` or
  `TRUNCATE`, nor a wider `UPDATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0093 creates one new, empty
  table (no backfill) and needs no maintenance window. Its down migration
  refuses while any item is stored.

- **Migration `0094_tracking_resolutions` (RT-451 S5).** Run
  [`sql/tracking-resolutions-domain-grants.sql`](sql/tracking-resolutions-domain-grants.sql)
  after `migrate up` and before the API and the worker start (the worker's
  sale effect writer reads `tracking_resolution_lines` and has no boot check),
  in the same step 2 of [`deploy/README.md`](../../deploy/README.md#deploy),
  with the same `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `tracking_resolutions` and `tracking_resolution_lines`: the owner-only bind
  (`POST /api/inventory/v1/tracking-resolutions/{saleId}/bind`) appends one
  resolution and its line bindings, the queue read
  (`GET /api/inventory/v1/tracking-resolutions`) and the worker's sale effect
  writer read them. No `UPDATE` or `DELETE` policy (append-only): never grant
  `UPDATE`, `DELETE` or `TRUNCATE`. Without the grants the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on
  either table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0094 creates two new, empty
  tables (no backfill) and needs no maintenance window. Its down migration
  refuses while any resolution is stored.

- **Migration `0095_posting_resolution_tracking` (RT-451 S6).** No grant
  step: it adds four nullable columns to `erpnext_posting_resolution`
  (`tracking_mode`, `tracking_identity_id`, `erpnext_batch_ref`,
  `erp_hold_cause`), which the domain role's existing `SELECT` and `INSERT`
  cover. The worker's freeze also reads `erpnext_tracking_map`,
  `sale_line_findings` and `tracking_resolution_lines`, which the 0089 and 0094
  grant steps already give the domain role, so those steps must have run (they
  run every release). Lock impact: a short ACCESS EXCLUSIVE for the catalog-only
  column adds and `NOT VALID` CHECKs, then each `VALIDATE` scans under SHARE
  UPDATE EXCLUSIVE without blocking the feed or the worker; no maintenance
  window. Its down migration refuses while any line has a frozen tracking
  identity.

- **Migration `0096_erp_stock_import` (RT-1288).** Run
  [`sql/erp-stock-import-domain-grants.sql`](sql/erp-stock-import-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `erp_stock_import_runs` and `erp_stock_import_pages` (the
  Connector's stock-import pull opens runs and pages and closes stale ones; the
  report records its page and closes or advances its run), and `SELECT` and
  `INSERT` on `erp_stock_import_rows` and `erp_stock_import_findings`
  (append-only). No `DELETE` policy on any of them: never grant `DELETE` or
  `TRUNCATE`. The import writes `stock_movements` and
  `inventory_effect_integration` with the privileges the domain role already
  holds. Without the grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`).
  The auth lookup role must hold no privilege on the four tables
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0096 creates four new, empty tables and
  swaps one CHECK on `inventory_effect_integration`, added `NOT VALID` (no
  table scan; the brief swap lock only); it needs no maintenance window. Its
  down migration refuses while any import run is stored.

- [`sql/tenant-product-categories-domain-grants.sql`](sql/tenant-product-categories-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `tenant_product_categories` and column-level `UPDATE` on its `name` and
  `retired_at` only (the Console adds, renames and retires categories). Never
  grant `DELETE` or `TRUNCATE`, nor a wider `UPDATE`.
- **Migration `0097_tenant_product_brands` (RT-1334, RT-286 S1).** Run
  [`sql/tenant-product-brands-domain-grants.sql`](sql/tenant-product-brands-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `tenant_product_brands` and column-level `UPDATE` on its `name` only (the
  Console lists, creates and renames brands; the boot check reads the column
  from `domainRequiredColumns`). No `DELETE` policy: never grant `DELETE` or
  `TRUNCATE`, nor a wider `UPDATE`. `tenant_products.brand_id` needs nothing
  new: the domain role already reads and writes `tenant_products`. Without the
  grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup
  role must hold no privilege on the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).
  0097 creates one new, empty table and adds a nullable column (no backfill);
  it needs no maintenance window. Its down migration refuses while any brand
  is stored.

- **Migration `0099_sale_tender_voucher` (RT-1114).** No new grant. It adds
  the nullable `sale_tenders.redemption_id` column (covered by the existing
  table-level `SELECT` and `INSERT` on `sale_tenders`), a CHECK, an FK onto a
  new `voucher_redemptions (tenant_id, store_id, id)` key. Its partial unique
  index (one tender per redemption) is the separate single-statement
  `0102_sale_tenders_redemption_idx`, built `CONCURRENTLY` (no lock that
  blocks reads or writes of `sale_tenders`); apply both before the flag below
  is ever turned on. Capture validates a voucher tender by locking its redemption row
  `FOR NO KEY UPDATE`, which needs the column-level `UPDATE` that
  [`sql/voucher-redemptions-domain-grants.sql`](sql/voucher-redemptions-domain-grants.sql)
  (0092) already grants; nothing reaches that path while
  `POS_SALE_VOUCHER_TENDER_ENABLED` is off. 0099 rewrites no table, builds no
  index on `sale_tenders`, takes short `ACCESS EXCLUSIVE` locks on
  `sale_tenders` and `voucher_redemptions` (every CHECK and the FK are
  `NOT VALID`) and needs no maintenance window. Its down migration refuses
  while any voucher tender is stored.

- **Migrations `0100_sale_lines_promotion_key_idx` and `0101_offer_engine`
  (RT-1336, RT-286 S3).** Run
  [`sql/offer-engine-domain-grants.sql`](sql/offer-engine-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  the ten Offer Engine tables (`offers`, `offer_versions`,
  `offer_version_stores`, `offer_version_rules`, `offer_pauses`,
  `offer_pack_revisions`, `offer_pack_store_revisions`,
  `offer_pack_eligible_products`, `sale_line_promotions`,
  `sale_return_promotion_clawbacks`), plus column-level `UPDATE` only on
  `offers` (the draft, end and archive columns), `offer_pauses (resumed_at,
  resumed_by_user_id)`, `offer_pack_store_revisions (applied_revision)` and
  `offer_pack_eligible_products (to_revision)`; the boot check reads the
  columns from `domainRequiredColumns`. Versions, their scope and rules, Pack
  revisions, promotion facts and clawbacks get no `UPDATE`: they are
  append-only, and a 0101 trigger also refuses `UPDATE`, `DELETE` and
  `TRUNCATE` on them for every role. No `DELETE` policy on any of the ten:
  never grant `DELETE` or `TRUNCATE`, nor a wider `UPDATE`. Without the grants
  the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0100 builds one
  index on `sale_lines` CONCURRENTLY (one statement, blocks no read or write);
  0101 creates ten new, empty tables (no backfill) and a key on
  `tenant_product_categories`; neither needs a maintenance window. The 0101
  down migration refuses while any offer or Offer Pack revision is stored.

- **Migration `0122_sale_line_pricing_provenance` (RT-1151, RT-282 PR-07).** Run
  [`sql/sale-line-pricing-provenance-domain-grants.sql`](sql/sale-line-pricing-provenance-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `sale_line_pricing_provenance`, where sale capture stores the pricing
  provenance a till sends with a line. No `UPDATE`: the rows are frozen sale
  facts, and a 0122 trigger refuses `UPDATE`, `DELETE` and `TRUNCATE` for every
  role. Never grant `DELETE` or `TRUNCATE`. Without the grants the API refuses
  to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on it (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0122 creates one new, empty
  table (no backfill, no change to `sale_lines`; its FK takes a short lock on
  `sale_lines` under `lock_timeout` 2s) and needs no maintenance window. Its
  down migration refuses while any row is stored.

- **Migration `0198_sale_pricing_capture` (RTV-20 B5).** Run
  [`sql/sale-pricing-capture-domain-grants.sql`](sql/sale-pricing-capture-domain-grants.sql)
  after `migrate up` and before the API starts, in step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy). It grants the domain role
  `SELECT` and `INSERT` on `sale_line_pricing_capture` and `sale_pricing_context`,
  where sale capture stores how the till priced a sale. No `UPDATE`, `DELETE` or
  `TRUNCATE`. Without the grants the API refuses to boot. 0198 creates two new,
  empty tables and needs no maintenance window. Its down migration refuses while
  any row is stored.

- **Migration `0201_pricing_sale_revalidation_findings` (RTV-20 B5).** Run
  [`sql/pricing-revalidation-findings-domain-grants.sql`](sql/pricing-revalidation-findings-domain-grants.sql)
  after `migrate up` and before the API starts, in step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy). It grants the domain role
  `SELECT` and `INSERT` on `pricing_sale_line_findings`, where asynchronous sale
  price revalidation records append-only findings. No `UPDATE`, `DELETE` or
  `TRUNCATE`. Without the grants the API refuses to boot. 0201 creates one new,
  empty table and needs no maintenance window. Its down migration refuses while
  any row is stored.

- **Migration `0103_tracking_identity_birth` (RT-453).** Run
  [`sql/tracking-identity-birth-domain-grants.sql`](sql/tracking-identity-birth-domain-grants.sql)
  after `migrate up` and before the API and worker start, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `INSERT` on
  `tracking_identities` and `erpnext_tracking_map`: identity birth from ERP
  evidence (the worker's tracking master read and the API's stock import
  report) now writes them, which the 0045 entry above deferred. It also grants
  `SELECT` and `INSERT` on the four new append-only tables
  `tracking_identity_births`, `erp_stock_import_row_resolutions`,
  `inventory_identity_anchors` and `inventory_identity_anchor_lines`. No
  `UPDATE` or `DELETE` policy on any of them: never grant `UPDATE`, `DELETE`
  or `TRUNCATE`. An ERP-evidence expiry change goes through the RT-449
  correction, whose privileges the 0072 step already grants. Without the grants
  the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on the four new tables (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).
  Migration `0193_erpnext_batch_reported_expiry` (RTV-131) adds three columns to
  `erpnext_tracking_map`: run the same script again after it. It also grants the
  domain role `UPDATE` on those three columns only.
  0103 creates four new, empty tables and widens the
  `erpnext_reconciliation_result` class CHECK with `tracking_mismatch` (`NOT
  VALID`, then `VALIDATE` under SHARE UPDATE EXCLUSIVE after the commit); it
  needs no maintenance window. Its down migration refuses while any birth,
  resolution, identity anchor or `tracking_mismatch` result is stored.

- **Migration `0105_tenant_access_entitlements` (RT-1353).** Run
  [`sql/tenant-access-entitlements-domain-grants.sql`](sql/tenant-access-entitlements-domain-grants.sql)
  after `migrate up` and before the API and worker start, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `tenant_access_entitlements` (the tenant access state,
  `restricted` or `unrestricted`): POS pairing, the posting row creation, the
  posting feed and the Console read select it, the signup transaction inserts
  it and the platform-admin unlock and mark-provisioned actions update it. The
  RLS policies decide who may write (a platform admin only, inside the target
  tenant's context). Never grant `DELETE` or `TRUNCATE`. Without the grants the
  API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold
  no privilege on the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0105 creates one
  new, empty table (no backfill: a tenant with no row is `unrestricted`) and
  needs no maintenance window; its foreign keys run under `lock_timeout` 2s.
  Its down migration drops the table and so discards every restriction: a
  restricted tenant then reads `unrestricted`.

- **Migration `0109_erp_provisioning` (RT-1357, RT-1352 PB-B).** Run
  [`sql/erp-provisioning-domain-grants.sql`](sql/erp-provisioning-domain-grants.sql)
  after `migrate up` and before the API and worker start, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role (the API and the worker
  share it) `SELECT`, `INSERT` and `UPDATE` on `erp_provisioning_request` and
  `erp_provisioner_credential`, and `SELECT` and `INSERT` only on the
  append-only `erp_provisioning_step_log`. Never `DELETE` or `TRUNCATE`. The auth
  lookup role must hold no privilege on any of the three tables
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). All three tables are FORCE ROW LEVEL
  SECURITY. **New session setting `app.is_provisioner = 'true'`:** the ERP
  provisioner's machine bearer (PB-C) sets it, only on the provisioner-bearer
  path and never together with `app.is_platform_admin`. Only these three
  tables' policies read it: it reads and updates requests across tenants,
  appends step-log rows, and cannot create a request, read the credential
  table or write `tenant_access_entitlements` or any other table. A platform
  admin creates requests and manages the credential table; a tenant reads only
  its own requests and step log. 0109 creates empty tables, adds a nullable
  column and CHECKs (added `NOT VALID` and validated in their own
  transactions, under `lock_timeout` 2s) and seeds one `users` row, the system
  actor (`00000000-0000-7000-8000-000000001357`): it has no password hash, no
  external identity, no membership and is never a platform admin (a CHECK on
  `users` keeps it so); PB-C must not surface it in any user listing. It needs
  no maintenance window and no backfill. Its down migration refuses while any
  request, step-log row, credential, provisioner token or managed registration
  exists. Rollback of the grants: see the script's header.

- **Sync-failure alert role (RT-1556), owner step.** The alert sweep no longer
  runs on the `DATABASE_URL` role. After `migrate up` has applied 0130 and the
  step above, and before setting `SYNC_FAILURE_ALERT_ENABLED=true`, a superuser
  (on managed PostgreSQL, the provider's admin user) creates the role once per
  database cluster from
  [`sql/sync-failure-alert-role.sql`](sql/sync-failure-alert-role.sql):

  ```bash
  psql -X -v alert_role=sync_failure_alert -f docs/operations/sql/sync-failure-alert-role.sql
  ```

  Connection through libpq environment variables, never a URL argument. The
  file holds no credential: set the password in a separate step, `\password
  sync_failure_alert`, which prompts and sends only a hash. Store the resulting
  `SYNC_FAILURE_ALERT_DATABASE_URL` in the secret manager, like the other
  database URLs. It is not a routine every-release script, so
  `deploy/apply-domain-grants.sh` never applies it. Without the URL, the worker
  in production with the alert enabled refuses to boot; with the alert off it
  needs no role. Its grants are exactly the list above: grant it nothing else.
  The `DATABASE_URL` role keeps its `SELECT, INSERT, UPDATE` on the two alert
  tables for now (the API's boot check still requires them); revoking them from
  the domain role is a separate follow-up.

- **Migration `0195_sync_failure_alert_opening` (RTV-93).** The alert also
  reads the business start date and its opening balances. Stop the old worker
  before the new one starts: it does not know the business-wide windows and
  would close them, so the email would be sent again. A role created from the
  current template already has every grant. A role created before 0195 needs
  the grants below, run by the same superuser **after the old worker stopped and
  before the new one starts**: the boot check refuses both a missing and an
  extra privilege, so the old worker does not boot with them and the new one does
  not boot without them.

  ```sql
  GRANT SELECT ON books_start_dates TO sync_failure_alert;
  GRANT SELECT (id, tenant_id, replaces_batch_id) ON books_cutover_batches TO sync_failure_alert;
  GRANT SELECT (tenant_id, batch_id, kind, posting_status_id) ON books_cutover_parts TO sync_failure_alert;
  ```

  To go back to the old worker, `REVOKE` the same three before it starts.

- **Migration `0196_sync_failure_alert_waiting` (RTV-153).** The alert can also
  report a silent till, unsent sales on a till and postings that wait too long,
  only with `SYNC_FAILURE_ALERT_WAITING_ENABLED=true`. A role created before 0196
  needs the grants below whether or not that switch is set, at the same point as
  for 0195: **after the old worker stopped and before the new one starts**.

  ```sql
  GRANT SELECT (id, tenant_id, store_id, label, revoked_at, retired_at, last_seen_at) ON devices TO sync_failure_alert;
  GRANT SELECT (device_id, tenant_id, last_seen_at, source_clock_at, sale_queue_pending, sale_queue_oldest_pending_at)
    ON device_health TO sync_failure_alert;
  ```

  To go back to the old worker, `REVOKE` the same two before it starts.

- **Migration `0135_redistribution_proposals` (RT-1600).** Run
  [`sql/redistribution-proposals-domain-grants.sql`](sql/redistribution-proposals-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `redistribution_proposals` and `redistribution_proposal_lines`
  (the W9 store redistribution proposals and their lines). An accept creates W3
  draft Transfers through the shipment Transfer grants. Never grant `DELETE` or
  `TRUNCATE`; the auth lookup role holds no privilege on either table. Without the
  grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`).

- **Migration `0130_sync_failure_alerts` (RT-1034).** Run
  [`sql/sync-failure-alerts-domain-grants.sql`](sql/sync-failure-alerts-domain-grants.sql)
  after `migrate up` and before the worker starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `sync_failure_alert_windows` and `sync_failure_alert_deliveries`
  (the sync-failure email alert's open conditions and per-recipient delivery
  claims). The alert gets no write grant on any posting, reconciliation or sale
  table. Never grant `DELETE` or `TRUNCATE`; the auth lookup role holds no
  privilege on either table. Without the grants the alert sweep fails with
  permission denied (it stays off unless `SYNC_FAILURE_ALERT_ENABLED=true`).

- **Migration `0106_cashier_suspensions` (RT-1138).** Run
  [`sql/cashier-suspensions-domain-grants.sql`](sql/cashier-suspensions-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `cashier_suspensions` (whether a cashier is suspended at a store):
  cashier admission, the POS roster and the Console list select it, and the
  suspend and reactivate routes insert and update it. The RLS policies fence each
  tenant to its own rows. Never grant `DELETE` or `TRUNCATE`. Without the grants
  the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0106 creates
  one new, empty table (no backfill: a cashier with no row is not suspended) and
  needs no maintenance window; its foreign keys run under `lock_timeout` 2s. Its
  down migration drops the table, which would make every suspended cashier
  admissible again, so it refuses while any cashier is still suspended.

- **Migration `0107_credit_reversal_voucher_refund` (RT-1343 item 2).** No
  deploy step and no grant change: it only widens the
  `sale_credit_reversal_tenders_method_valid` CHECK to accept `voucher`, so a
  credit void can mirror a voucher sale tender. The new CHECK is a superset of
  the old one, so existing rows validate, and it needs no maintenance window.
  Its down migration restores the narrower CHECK and therefore FAILS while any
  `voucher` refund tender exists (constraint validation is not subject to RLS);
  roll back the RT-1343 item 2 API first.

- **Migration `0108_pending_signups` (RT-1350 slice 2).** Run
  [`sql/pending-signups-domain-grants.sql`](sql/pending-signups-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on `pending_signups` (a requested, not yet completed self-signup) and
  `SELECT` and `INSERT` on `user_consents` (the append-only consent record). Both
  tables are pre-tenant: RLS is forced with no tenant policy and one
  platform-admin policy per command, so only the signup service, inside a
  platform-admin context, can reach them. Never grant `DELETE` (the purge job of
  a later slice adds it for `pending_signups`) or `TRUNCATE`. Without the grants
  the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on either table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`): it has
  BYPASSRLS and the rows hold email addresses. 0108 creates two new, empty tables
  (no backfill) and needs no maintenance window; its foreign keys run under
  `lock_timeout` 2s. Its down migration drops both tables and so discards every
  pending signup and consent record.

- **Migration `0121_pricing_core` (RT-1151, RT-282 PR-05).** Run
  [`sql/pricing-domain-grants.sql`](sql/pricing-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  the seven Retail Pricing tables (`change_sets`, `price_books`, `price_zones`,
  `pricing_revisions`, `pricing_revision_stores`, `price_zone_memberships`,
  `price_events`), plus column-level `UPDATE` only on `change_sets` (the
  lifecycle columns), `price_books (name)`, `price_zones (name, retired_at,
  retired_by_user_id, retire_reason)`, and `price_zone_memberships` /
  `price_events (state, ended_in_revision)`; the boot check reads the columns
  from `domainRequiredColumns`. Pricing revisions and the Store fan-out get no
  `UPDATE`: they are append-only, and a 0121 trigger refuses `UPDATE`, `DELETE`
  and `TRUNCATE` on them for every role; every other pricing table refuses
  `DELETE` and `TRUNCATE`. No `DELETE` policy on any of the seven: never grant
  `DELETE` or `TRUNCATE`, nor a wider `UPDATE`. Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0121 creates seven new,
  empty tables (no backfill, no change to any existing table) and needs no
  maintenance window. Its down migration refuses while any Change Set or Price
  Book is stored. No runtime reads or writes the tables until RT-1484.
  Since migration `0163_pos_pricing_stream_state` (RTV-20 B2) the same script
  also grants column-level `UPDATE` on `change_sets (critical)`, so it runs
  after 0163; a 0163 trigger lets the flag change only while the set is a draft.

- **Migration `0163_pos_pricing_stream_state` (RTV-20 B2, successor of RT-1486).** Run
  [`sql/pos-pricing-stream-domain-grants.sql`](sql/pos-pricing-stream-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `pricing_offline_policy_revisions`, `pricing_device_revision_state` and
  `pricing_device_clock_incidents`, plus column-level `UPDATE` on what a till
  last reported in `pricing_device_revision_state` (every column but
  `tenant_id`, `store_id` and `device_id`). The offline settings and the clock
  incidents are append-only: a 0163 trigger refuses `UPDATE`, `DELETE` and
  `TRUNCATE` for every role. No `DELETE` policy on any of them: never grant
  `DELETE` or `TRUNCATE`, nor a wider `UPDATE`. Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0163 creates three new,
  empty tables and adds `critical` (default `false`) to `change_sets` and
  `pricing_revisions`, with no backfill, and needs no maintenance window. Its
  down migration refuses while any setting, device state, clock incident or
  critical Change Set is stored. No runtime reads or writes them until RTV-20 B3.

- **Migration `0167_write_off_approvals` (RTV-28).** Run
  [`sql/write-off-approvals-domain-grants.sql`](sql/write-off-approvals-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `write_off_requests`, `write_off_request_lines`, `write_off_request_overlaps`,
  `write_off_records` and `stock_counts`, plus column-level `UPDATE` on the
  decision of a request (`state`, `decided_by`, `decided_at`,
  `decision_reason`). 0167 triggers refuse any other change, `DELETE` and
  `TRUNCATE` for every role. No `DELETE` policy on any of them: never grant
  `DELETE` or `TRUNCATE`, nor a wider `UPDATE`. Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0167 creates four new,
  empty tables, adds the limit columns to `tenant_inventory_settings` and
  `writer_xid` to `stock_counts`, with no backfill. Its foreign keys lock
  `stock_movements`, `stores` and `tenant_products` against writes until it
  commits, so run it at low traffic; `lock_timeout` is 2s, and after a timeout
  nothing has changed and it can be run again. Its down migration refuses while a request, a record or a chosen limit
  is stored. **Once the runtime that reads it is deployed, every tenant starts
  with a limit of zero: every manual write-off needs a second person.**

- **Migration `0183_approval_request_kinds` (RTV-46).** Run
  [`sql/approval-request-kinds-domain-grants.sql`](sql/approval-request-kinds-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `supplier_return_requests`, `supplier_return_request_lines` and
  `transfer_short_close_requests`. 0183 triggers refuse `UPDATE`, `DELETE` and
  `TRUNCATE` for every role: never grant them. Without the grants the API
  refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no
  privilege on them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0183 creates three new,
  empty tables and widens the checks of the 0167 tables, with no backfill;
  `lock_timeout` is 2s, and after a timeout nothing has changed and it can be
  run again. Its down migration refuses while a request of a new kind is stored.
  An API image older than 0183 cannot approve a request of a new kind: its
  transaction fails and nothing changes.

- **Migration `0123_price_change_set_items_lines` (RT-1151, RT-282 PR-05).** Run
  [`sql/price-change-set-content-domain-grants.sql`](sql/price-change-set-content-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  the six Price Change Set content tables (`price_change_set_item_lists`,
  `price_change_set_items`, `price_change_set_validations`,
  `price_change_set_lines`, `price_change_set_preview_lines`,
  `price_change_set_preview_memberships`), plus column-level `UPDATE` only on
  `price_change_set_lines (new_event_id, result_ids)`, the publish record a
  0123 guard lets the publishing transaction set once; the boot check reads
  the columns from `domainRequiredColumns`. Everything else is insert-only: a
  0123 trigger refuses `UPDATE`, `DELETE` and `TRUNCATE` for every role (lines
  refuse `DELETE` and `TRUNCATE`). No `DELETE` policy on any of them: never
  grant `DELETE` or `TRUNCATE`, nor a wider `UPDATE`. Without the grants the
  API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0123 creates six
  new, empty tables, plus triggers and a partial unique index on 0121's
  `change_sets` and a COMMIT-time trigger on its `pricing_revisions` (unused
  before RT-1484), with no backfill, and needs no maintenance window. Its
  COMMIT-time checks run only under the row's own `app.current_tenant`, so a
  role without `BYPASSRLS` writes pricing content for one tenant per
  transaction (a backfill or ops script too). A `legacy_import` Change Set is
  written only under `app.system_privilege = 'pricing_legacy_import'`. Its down
  migration refuses while any item list or validation is stored. No runtime
  reads or writes the tables until RT-1484.

- **Migration `0124_catalog_import` (RT-1503, spec 049 S2).** Run
  [`sql/catalog-import-domain-grants.sql`](sql/catalog-import-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT`, `INSERT` and
  `UPDATE` on the three manual-import tables (`catalog_import_mapping_profiles`,
  `catalog_import_batches`, `catalog_import_rows`), plus `DELETE` on
  `catalog_import_rows` only: a re-upload replaces the old file's rows and the
  retention purge removes them (OD-6). The batches are the lasting import
  summary: there is no `DELETE` policy and a 0124 trigger refuses `DELETE` and
  `TRUNCATE` for every role; the mapping profiles have no `DELETE` policy.
  Never grant `TRUNCATE` on any of them, nor `DELETE` on the batches or the
  profiles (the script revokes both and fails if either is held). Without the
  grants the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup
  role must hold no privilege on them (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0124
  creates three new, empty tables (no backfill, no change to any existing
  table) and needs no maintenance window. Its foreign keys take `SHARE ROW
  EXCLUSIVE` on `tenants` and `tenant_products` until its single transaction
  commits, so writes to those tables wait briefly; with `lock_timeout` 2s,
  0124 fails (and changes nothing) if a conflicting writer holds a lock longer,
  and `migrate up` is then simply re-run. The grants script also checks that
  the auth lookup role holds no table or column privilege on the three tables:
  `deploy/apply-domain-grants.sh` passes `-v lookup_role=<role>` from
  `LOOKUP_DB_ROLE` on every release (RT-1558), so no manual run is needed
  before deploying 0124. Its down migration refuses while any
  batch or mapping profile is stored. No runtime reads or writes the tables
  until RT-1505 / RT-1507.

- **Migration `0132_pricing_authority_freeze` (RT-1485, spec 044 PR-16a-1).** Run
  [`sql/pricing-authority-domain-grants.sql`](sql/pricing-authority-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` only on
  `tenant_pricing_authority`. Never grant the domain role `INSERT`, `UPDATE`,
  `DELETE` or `TRUNCATE` on it, nor any privilege on `pricing_import_runs` or
  `pricing_cutover_runs` until the slice that writes them (PR-16a-2, PR-16b)
  says so: a runtime role that can change the authority row could unfreeze its
  own legacy prices. Without the grant the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must hold no privilege on the
  three tables (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0132 seeds one `legacy` row per
  tenant and adds triggers that change nothing while every tenant is `legacy`;
  no maintenance window. Its down migration refuses while any authority row is
  not `legacy` or any run row exists. **Before it runs**, see
  [Before migration 0132](#before-migration-0132-pricing_projection_writer).
  **PR-16a-2a (legacy import CLI, RT-1485):** the same script now also grants
  `SELECT, INSERT` on `pricing_import_runs` (the import's watermark rows; never
  `UPDATE` or `DELETE`). The API refuses to boot without them, so the release
  that ships this runs step 2 before the API, as every release does.
  **Startup guard (RTV-21):** the API and the worker now read this table for every
  tenant before they start, each row under that tenant's own pin, so both need the
  `SELECT` grant and an applied 0132. Neither starts while a tenant is not
  `legacy`, unless the build declares pricing support
  ([`deploy/README.md`](../../deploy/README.md#deploy)).

- **Migration `0143_cashier_authorization_losses` (RT-1621).** Run
  [`sql/cashier-authorization-losses-domain-grants.sql`](sql/cashier-authorization-losses-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `SELECT` and `INSERT` on
  `cashier_authorization_losses`: a membership role or store-access change
  inserts a marker when the cashier loses authorization at a store where they
  hold no live admission, and the quarantine repair selects the markers as
  boundaries. Never grant `UPDATE`, `DELETE` or `TRUNCATE`. Without the grants
  the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`). The auth lookup role must
  hold no privilege on the table (`AUTH_LOOKUP_FORBIDDEN_GRANTS`). 0143 creates
  one new, empty table (no backfill: losses before it are unknowable) and needs
  no maintenance window; its foreign keys run under `lock_timeout` 2s. Its down
  migration refuses while any marker exists, because dropping them would let
  the repair attribute sales inside a restored gap again.

- **Console device revoke (RT-365, on migration `0040_device_lifecycle`).** Run
  [`sql/device-lifecycle-domain-grants.sql`](sql/device-lifecycle-domain-grants.sql)
  after `migrate up` and before the API starts, in the same step 2 of
  [`deploy/README.md`](../../deploy/README.md#deploy), with the same
  `-v domain_role=<role>`. It grants the domain role `UPDATE` on `devices`:
  `POST /api/v1/devices/{deviceId}/revoke` locks the device row `FOR UPDATE`
  and sets the revoke fields. No earlier domain path wrote `devices`, so an
  environment provisioned before RT-365 lacks it. Equivalent statement:
  `GRANT UPDATE ON devices TO <DATABASE_URL role>;`. Never grant `DELETE` or
  `TRUNCATE`. Without the grant the API refuses to boot
  (`DOMAIN_REQUIRED_GRANTS`) rather than failing every revoke with 500. The
  shift-open path does not need it (its device lifecycle lock is an advisory
  lock).

- **Console pairing codes (RT-367, on migrations `0024` / `0040`).** The same
  script also grants the domain role `SELECT`, `INSERT`, `UPDATE` on
  `pairing_codes`. `INSERT` is new: `POST /api/v1/pairing-codes` issues a code
  as the domain role, where until RT-367 only the owner-run CLI inserted codes
  as the table owner. `SELECT` serves the list, the cancel and the
  one-replacement check; `UPDATE` the cancel and the redemption's attempt
  count and burn. Equivalent statement:
  `GRANT SELECT, INSERT, UPDATE ON pairing_codes TO <DATABASE_URL role>;`.
  Never grant `DELETE` or `TRUNCATE` (spent codes are retained). Without it
  the API refuses to boot (`DOMAIN_REQUIRED_GRANTS`) rather than failing every
  issue with 500. The lookup role keeps `SELECT` only on `pairing_codes`
  (`AUTH_LOOKUP_FORBIDDEN_GRANTS`).

## users.password_hash belongs to the lookup role (RT-1249)

`users` has no row security. RT-147 probe 5 (2026-11-05, lab-02, database
`rtlab`) found that the domain role held table-level `SELECT`, `INSERT`,
`UPDATE` and `DELETE` on it. A leaked domain credential, or an injection in any
domain path, could therefore read or overwrite every tenant's password hashes.
Only the auth lookup role needs `password_hash` (sign-in, rehash on sign-in,
reset; `AuthService` runs on `AUTH_LOOKUP_POOL`). It keeps `SELECT` and `UPDATE`
on `users`.

[`sql/users-columns-domain-grants.sql`](sql/users-columns-domain-grants.sql)
runs in step 2 of every release. It revokes the domain role's table-level
`SELECT`, `INSERT` and `UPDATE` on `users`, and grants these columns:

| Column | Privilege | Domain code that needs it |
| --- | --- | --- |
| `id` | `SELECT` | every join and lookup by user |
| `email` | `SELECT` | `MembershipRepository` (`listForTenant`, `findUserSummary`), `MembershipsRepository`, `InvitationsRepository.findUserByEmail` |
| `display_name` | `SELECT` | membership reads, console people names, sale history, stuck shifts, cashier and POS operator rosters |
| `is_platform_admin` | `SELECT` | `MembershipRepository.isPlatformAdmin` / `findUserSummary`, invitation acceptance, support-session origin audit |
| `deleted_at` | `SELECT` | the live-user filter of every read above |
| `id`, `email`, `display_name`, `email_verified_at` | `INSERT` | `InvitationsRepository.insertUser` (RT-937 new user; `password_hash` stays `NULL`) |

No `UPDATE`: no domain code updates `users`. The full list, with each file, is
in `apps/api/src/auth/grants/users-columns.grants.ts`. The test harness gives
`app_test` the same list, so every real-Postgres suite that uses the harness
role runs domain code without `password_hash`.

PostgreSQL checks a privilege for every column a statement names, even one
whose value is `DEFAULT`. Domain code must therefore name `users` columns
explicitly: no `SELECT *`, no Drizzle `.select()` without a projection, and no
`db.insert(users)` (Drizzle names every column).

**The first deploy with this script.** Step 2 runs while the previous release
may still serve (until step 3 starts the new one). In that window the previous
release's invitation acceptance names `password_hash` (its Drizzle select and
insert name every column) and fails with 500, and if that release restarts it
refuses to boot (its check wants table-level `INSERT` on `users`). Nothing is
written; the window closes when step 3 starts the new release. Every other
domain read in the previous release already names only granted columns.

**Recorded, not changed:** the lab domain role's table-wide `DELETE` on `users`.
No documented grant asks for it. Whether to revoke it is a separate owner
decision (RT-1249); the script neither grants nor revokes it.

**Owner-run CLIs** that write `users` must run as the migration owner, like
`migrate`, never with the API's `DATABASE_URL`. These are `bootstrap-pilot`
(it inserts `clerk_user_id` and `is_platform_admin`) and
`identity-link-cutover`.

**Lab check (owner, after the script has run).** As the migration owner:

```sql
SELECT r.rolname, p.priv,
       has_column_privilege(r.rolname, 'public.users', 'password_hash', p.priv) AS held
  FROM (VALUES ('<domain role>'), ('auth_lookup')) AS r(rolname)
 CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS p(priv)
 ORDER BY 1, 2;
```

Expected: `f` on every domain-role row, and `t` for `auth_lookup` `SELECT` and
`UPDATE` (its `INSERT` is `f`, by design). The API must still pass
`/health/ready`, which also proves the boot check passed. This query does not
see a role the domain role can only `SET ROLE` to; the script's own
verification and the boot check do.

**Rolling back to a release from before RT-1249.** Such a release's boot check
requires table-level `INSERT` on `users`, and its invitation code reads and
inserts whole rows, so on these grants it refuses to boot. The lab's app-only
auto-revert restores the previous images without re-running grants, so it would
leave the API down.

Before starting a pre-RT-1249 release, run
[`sql/users-columns-rollback.sql`](sql/users-columns-rollback.sql) as the
migration owner (`psql -X -v domain_role=<role> -f ...`). The release bundle
does not ship it; on a host, run its one statement directly:
`GRANT SELECT, INSERT ON users TO <domain role>;`. It restores
table-level `SELECT` and `INSERT` (not `UPDATE`), which **re-opens the RT-147
finding**: the domain role can read every tenant's password hash again, and
insert `users` rows with any value, including `is_platform_admin = true` and a
chosen `password_hash`. Keep it only while the pre-RT-1249 release runs. Run
`users-columns-domain-grants.sql` **before** starting a release from RT-1249
on (a normal deploy does so in step 2): its boot check refuses to start while
the rollback grants are in place.

## Redis credential

`docker-compose.prod.yml` requires `REDIS_PASSWORD` and starts Redis with
`requirepass`. The password is written to a mode-600 config file inside the
container and removed from the server's environment before `redis-server`
starts, so it does not appear in the process command line or the logs. It is
still visible to anyone who can run `docker inspect` on the host, like the
database URLs; restrict Docker access on the host accordingly.

## audit_events is append-only for every role

Migration `0034_audit_events_append_only` (RT-133) adds triggers that refuse
`UPDATE`, `DELETE` and `TRUNCATE` on `audit_events` for **every** role,
including the domain role, the platform-admin GUC path and the table owner.
Grants alone cannot provide this guarantee, because runtime role grants are
provisioned outside migrations. Only two writes besides `INSERT` remain:

- **Retention marking:** `retention_marked_at` may be set once, from `NULL` to
  a timestamp, with every other column unchanged. The column grant from
  `0005_audit_retention_privileges` keeps this to `audit_retention_worker`,
  which the worker's sweep connects as (`AUDIT_RETENTION_DATABASE_URL`,
  RT-353). The trigger itself allows the marker write for any role, so the
  worker refuses to boot if the domain role holds that `UPDATE`.
  Retention never deletes audit rows.
- **`ON DELETE SET NULL`:** hard-deleting a referenced user or store nulls
  `actor_user_id` / `store_id` through the foreign key's referential action.
  The audit row itself is kept.

Anything else fails with SQLSTATE `42501` and an `append-only` message.
Break-glass requires a deliberate DDL step (dropping or disabling the
triggers), performed with the migration credential, never from the API or
worker.
