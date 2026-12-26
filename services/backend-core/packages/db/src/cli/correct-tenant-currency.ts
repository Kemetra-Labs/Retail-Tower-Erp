#!/usr/bin/env node
/**
 * RTV-162 — support command: move a tenant that was created in the column default (USD) to the
 * currency new tenants now get (`LOCALE_V1.currency`, EGP).
 *
 * Usage:
 *   DATABASE_URL=... node dist/cli/correct-tenant-currency.js --tenant <uuid>           # dry run
 *   DATABASE_URL=... node dist/cli/correct-tenant-currency.js --tenant <uuid> --apply
 *
 * A dry run is the default and writes nothing. No amount is ever converted. Only a USD tenant is
 * corrected. It refuses (exit 3) when the tenant holds any of these:
 *   - in a setup table (prices, price lists, the cash variance policy): a row in another currency
 *     than EGP, retired and historical rows included;
 *   - in every other tenant table with a currency column (sales, purchasing, vouchers, shifts and so
 *     on): any row with a currency, EGP included;
 *   - any quarantined sale, whose currency may be unreadable.
 * The tables are read from the database catalog, so a table added later is checked without a change
 * here, and is treated as a document table. Exit codes: 0 done (or nothing to do), 1 error, 2 bad
 * arguments, 3 refused.
 *
 * Run it while nobody is using the shop: a request that read USD just before the commit can still
 * write one USD record after it. Running it again finds that record and refuses
 * (`records_in_another_currency`).
 *
 * Running it against a shared or live database is a live data change that needs the owner's yes.
 */
import { randomUUID } from "node:crypto";

import { Client, type ClientBase } from "pg";

import { LOCALE_V1 } from "../locale";

export const TENANT_CURRENCY_CORRECTED_ACTION = "tenant.currency_corrected";

/** The column default a tenant was created with before RTV-162; the only value this command replaces. */
const CORRECTABLE_CURRENCY = "USD";

/** A quarantined sale keeps its amount even when its currency could not be read (the column is NULL). */
const QUARANTINE_TABLE = "sale_quarantine_items";

/** Settings in a currency, not records of money: rows already in the target currency stay valid. */
const SETUP_TABLES: ReadonlySet<string> = new Set([
  "cash_variance_policy_revisions",
  "price_books",
  "price_events",
  "price_history",
  "store_product_overrides",
  "tenant_products",
]);

export class TenantCurrencyRefusedError extends Error {
  constructor(
    readonly code:
      | "tenant_not_found"
      | "tenant_currency_not_correctable"
      | "tenant_has_stored_currency"
      | "records_in_another_currency",
    readonly tables: readonly string[] = [],
  ) {
    super(tables.length > 0 ? `${code}: ${tables.join(", ")}` : code);
    this.name = "TenantCurrencyRefusedError";
  }
}

export interface CorrectTenantCurrencyInput {
  readonly tenantId: string;
  readonly apply: boolean;
}

export interface CorrectTenantCurrencyResult {
  readonly tenantId: string;
  readonly from: string;
  readonly to: string;
  readonly outcome: "already_correct" | "would_correct" | "corrected";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseArgs(argv: readonly string[]): CorrectTenantCurrencyInput {
  let tenantId: string | undefined;
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply" && !apply) {
      apply = true;
    } else if (arg === "--tenant" && tenantId === undefined && UUID_RE.test(argv[i + 1] ?? "")) {
      tenantId = argv[(i += 1)];
    } else {
      throw new Error("usage: correct-tenant-currency --tenant <uuid> [--apply]");
    }
  }
  if (tenantId === undefined) throw new Error("usage: correct-tenant-currency --tenant <uuid> [--apply]");
  return { tenantId, apply };
}

/** Every tenant table with a currency column. `pg_catalog`, so a missing grant fails instead of hiding a table. */
export async function tenantCurrencyColumns(
  client: Pick<ClientBase, "query">,
): Promise<ReadonlyArray<{ table: string; column: string }>> {
  const r = await client.query<{ table: string; column: string }>(
    `SELECT c.relname AS "table", a.attname AS "column"
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND a.attnum > 0 AND NOT a.attisdropped AND a.attname LIKE '%currency\\_code'
        AND EXISTS (SELECT 1 FROM pg_attribute t
                     WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped)
      ORDER BY 1, 2`,
  );
  return r.rows;
}

/**
 * The tables that hold a row the currency change would contradict. With `strict`, a document table
 * blocks on any stored currency; without it (the tenant is already in the target), only on another one.
 */
async function blockingTables(client: ClientBase, tenantId: string, target: string, strict: boolean): Promise<string[]> {
  const blocking = new Set<string>();
  // sequential: one pg client runs its queries one at a time.
  for (const { table, column } of await tenantCurrencyColumns(client)) {
    const col = client.escapeIdentifier(column);
    const anyRow = strict && table === QUARANTINE_TABLE;
    const otherOnly = !strict || SETUP_TABLES.has(table);
    const filter = anyRow ? "" : ` AND ${col} IS NOT NULL${otherOnly ? ` AND ${col} <> $2` : ""}`;
    const r = await client.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM public.${client.escapeIdentifier(table)} WHERE tenant_id = $1${filter}) AS found`,
      !anyRow && otherOnly ? [tenantId, target] : [tenantId],
    );
    if (r.rows[0]?.found) blocking.add(table);
  }
  return [...blocking];
}

async function inTransaction(client: ClientBase, input: CorrectTenantCurrencyInput): Promise<CorrectTenantCurrencyResult> {
  const { tenantId, apply } = input;
  const to = LOCALE_V1.currency;
  // The tenant's own rows under FORCE RLS; `*` is the all-stores read of the store-scoped tables.
  await client.query(
    `SELECT set_config('app.current_tenant', $1, true), set_config('app.is_platform_admin', 'true', true),
            set_config('app.current_store', '*', true)`,
    [tenantId],
  );
  // An apply takes FOR UPDATE (not NO KEY UPDATE), which also holds off the foreign-key check of a
  // concurrent insert while the tables are read. A dry run takes no lock.
  const tenant = await client.query<{ currency: string }>(
    `SELECT default_currency_code AS currency FROM tenants WHERE id = $1 AND deleted_at IS NULL${apply ? " FOR UPDATE" : ""}`,
    [tenantId],
  );
  const from = tenant.rows[0]?.currency;
  if (from === undefined) throw new TenantCurrencyRefusedError("tenant_not_found");
  if (from !== to && from !== CORRECTABLE_CURRENCY) throw new TenantCurrencyRefusedError("tenant_currency_not_correctable");

  const tables = await blockingTables(client, tenantId, to, from !== to);
  if (tables.length > 0) {
    throw new TenantCurrencyRefusedError(from === to ? "records_in_another_currency" : "tenant_has_stored_currency", tables);
  }
  if (from === to) return { tenantId, from, to, outcome: "already_correct" };
  if (!apply) return { tenantId, from, to, outcome: "would_correct" };

  await client.query("UPDATE tenants SET default_currency_code = $2, updated_at = now() WHERE id = $1", [tenantId, to]);
  await client.query(
    `INSERT INTO audit_events (id, actor_label, tenant_id, action, target_type, target_id, metadata)
     VALUES ($1, 'support:correct-tenant-currency', $2, $3, 'tenant', $2, $4::jsonb)`,
    [randomUUID(), tenantId, TENANT_CURRENCY_CORRECTED_ACTION, JSON.stringify({ from, to })],
  );
  return { tenantId, from, to, outcome: "corrected" };
}

/** One transaction; only an applied correction commits. */
export async function correctTenantCurrency(
  client: ClientBase,
  input: CorrectTenantCurrencyInput,
): Promise<CorrectTenantCurrencyResult> {
  await client.query("BEGIN");
  try {
    const result = await inTransaction(client, input);
    await client.query(result.outcome === "corrected" ? "COMMIT" : "ROLLBACK");
    return result;
  } catch (err) {
    // A failing ROLLBACK must not mask the original error.
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

/** Runs the command and returns the process exit code. */
async function main(argv: readonly string[], databaseUrl: string | undefined): Promise<number> {
  let input: CorrectTenantCurrencyInput;
  try {
    input = parseArgs(argv);
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
  } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    console.log(JSON.stringify(await correctTenantCurrency(client, input)));
    return 0;
  } catch (err) {
    if (!(err instanceof TenantCurrencyRefusedError)) throw err;
    console.error(`correct-tenant-currency: refused, ${err.message}`);
    return 3;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main(process.argv.slice(2), process.env["DATABASE_URL"]).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err);
      process.exit(1);
    },
  );
}
