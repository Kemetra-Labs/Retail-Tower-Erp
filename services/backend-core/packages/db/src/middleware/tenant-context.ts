/**
 * `runWithTenantContext` — DB session middleware.
 *
 * Acquires a dedicated `PoolClient` from the supplied `pg.Pool`, opens a
 * transaction, sets the two GUCs that PostgreSQL RLS policies read
 * (`app.current_tenant`, `app.is_platform_admin`), runs the caller's work
 * function with the client, and commits / rolls back / releases cleanly.
 *
 * Why `set_config(name, value, true)` and not `SET LOCAL <name> = $1`:
 *   `SET LOCAL` is a PostgreSQL parser-level statement that does NOT accept
 *   parameter placeholders. `set_config(name, value, true)` is the
 *   parameterised equivalent — `is_local := true` makes the value scope to
 *   the current transaction, identical to `SET LOCAL`.
 *
 * Why a transaction is mandatory:
 *   `SET LOCAL` only persists for the duration of the surrounding
 *   transaction. Without `BEGIN`/`COMMIT`, a pooled connection would leak
 *   the GUC to whatever request next acquires it — a Constitution III
 *   violation. The tests assert that the GUC is unset after the callback
 *   returns and the connection is back in the pool.
 */
import type { Pool, PoolClient } from "pg";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Sentinel UUID used when `tenantId` is `null` (platform-admin, no tenant).
 *
 * PostgreSQL RLS policies cast `current_setting('app.current_tenant', true)::uuid`.
 * An empty string throws `invalid input syntax for type uuid: ""` before the
 * `OR is_platform_admin = 'true'` branch is reached — the OR does NOT short-circuit
 * the cast. NIL UUID passes the cast safely; platform access is then granted via
 * `app.is_platform_admin = 'true'`. NIL UUID never matches a real tenant row
 * because no tenant may be created with this id.
 */
const NIL_TENANT_ID = "00000000-0000-0000-0000-000000000000";

export interface TenantContext {
  /**
   * Active tenant UUID. Pass `null` for platform-admin operations that don't
   * have a tenant context. The middleware maps `null` to `NIL_TENANT_ID` so
   * RLS `::uuid` casts succeed; access is granted via `isPlatformAdmin: true`.
   */
  tenantId: string | null;
  /**
   * Whether the caller is a platform admin. Sets `app.is_platform_admin`
   * to the literal string `'true'` or `'false'`.
   */
  isPlatformAdmin: boolean;
}

function validateContext(ctx: TenantContext): void {
  if (ctx.tenantId !== null) {
    if (typeof ctx.tenantId !== "string" || !UUID_RE.test(ctx.tenantId)) {
      throw new Error(
        "runWithTenantContext: tenantId must be a UUID string or null",
      );
    }
  }
  if (typeof ctx.isPlatformAdmin !== "boolean") {
    throw new TypeError(
      "runWithTenantContext: isPlatformAdmin must be a boolean",
    );
  }
}

/**
 * Optional hooks of `runWithTenantContext`.
 */
export interface TenantContextHooks {
  /**
   * RT-1548 (BR-7): called synchronously after `work` resolved and immediately
   * before COMMIT is issued, with no await between the hook returning and the
   * COMMIT call. A throw rolls the transaction back (COMMIT is never issued)
   * and the error propagates. Used to refuse a COMMIT that would be issued
   * after a deadline.
   */
  beforeCommit?: (client: PoolClient) => void;
  /**
   * RTV-54: every statement of `work` sees the same moment of the database (REPEATABLE READ), and none can write
   * (READ ONLY), so it cannot fail to serialize. For a read whose statements must agree with each other. It is part of
   * BEGIN because PostgreSQL refuses to change the isolation level after the context is set.
   */
  oneSnapshot?: boolean;
}

/** Marks an error of a COMMIT whose outcome is unknown. In the global registry, so a second copy of this module agrees. */
const COMMIT_OUTCOME_UNKNOWN = Symbol.for("dp2.db.commitOutcomeUnknown");

/**
 * True when Postgres itself said that it rolled the transaction back: an `ERROR` with its SQLSTATE. Everything else
 * leaves the outcome open: a lost connection or a client timeout has no severity, a session the server ended is
 * `FATAL`, and class 08 is a connection failure reported by a proxy. When in doubt the outcome counts as unknown.
 */
function refusedByServer(err: unknown): boolean {
  const { severity, code } = (err ?? {}) as { severity?: unknown; code?: unknown };
  return severity === "ERROR" && typeof code === "string" && !code.startsWith("08");
}

/** True when node-postgres knew that the connection was gone and refused to send the statement: nothing was committed. */
function neverSent(err: Error): boolean {
  return err.message.endsWith("is not queryable");
}

async function commit(client: PoolClient): Promise<void> {
  try {
    await client.query("COMMIT");
  } catch (err) {
    if (err instanceof Error && !refusedByServer(err) && !neverSent(err)) {
      Object.defineProperty(err, COMMIT_OUTCOME_UNKNOWN, { value: true });
    }
    throw err;
  }
}

/**
 * RTV-76: true when `err`, or an error it was caused by, comes from a COMMIT that was sent but never answered, so the
 * work may or may not be durable. Running the same work again can apply it twice.
 */
export function isCommitOutcomeUnknown(err: unknown): boolean {
  for (let e = err, depth = 0; e instanceof Error && depth < 10; e = e.cause, depth += 1) {
    if ((e as { [COMMIT_OUTCOME_UNKNOWN]?: unknown })[COMMIT_OUTCOME_UNKNOWN] === true) return true;
  }
  return false;
}

/**
 * Runs `work(client)` inside a transaction with the tenant-context GUCs set.
 *
 * On success: COMMIT. On error: ROLLBACK and re-throw. Either way: release
 * the client back to the pool. When COMMIT was sent but its outcome is
 * unknown, the error satisfies `isCommitOutcomeUnknown` (RTV-76).
 *
 * The caller must NOT issue `BEGIN`/`COMMIT`/`ROLLBACK` from inside `work`.
 * Use `SAVEPOINT` if nested rollback is needed.
 */
export async function runWithTenantContext<T>(
  pool: Pool,
  ctx: TenantContext,
  work: (client: PoolClient) => Promise<T>,
  hooks?: TenantContextHooks,
): Promise<T> {
  validateContext(ctx);

  const client = await pool.connect();
  try {
    await client.query(hooks?.oneSnapshot === true ? "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY" : "BEGIN");
    try {
      // Use NIL_TENANT_ID when tenantId is null so the RLS policy's
      // current_setting(...)::uuid cast succeeds. Platform access is then
      // granted by the app.is_platform_admin GUC set below.
      await client.query(
        "SELECT set_config('app.current_tenant', $1, true)",
        [ctx.tenantId ?? NIL_TENANT_ID],
      );
      await client.query(
        "SELECT set_config('app.is_platform_admin', $1, true)",
        [ctx.isPlatformAdmin ? "true" : "false"],
      );
      const result = await work(client);
      hooks?.beforeCommit?.(client);
      await commit(client);
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Swallow — the original error is what matters.
      }
      throw err;
    }
  } finally {
    client.release();
  }
}

/**
 * Read both GUCs in their string form. Returns `null` for either field
 * when the GUC is unset on the connection (i.e., outside any
 * `runWithTenantContext` call).
 *
 * Useful for tests that prove `SET LOCAL` did not leak across pool
 * acquisitions.
 */
export async function readTenantContext(
  client: PoolClient,
): Promise<{ currentTenant: string | null; isPlatformAdmin: string | null }> {
  const r = await client.query<{
    current_tenant: string | null;
    is_platform_admin: string | null;
  }>(
    `SELECT
       NULLIF(current_setting('app.current_tenant', true), '') AS current_tenant,
       NULLIF(current_setting('app.is_platform_admin', true), '') AS is_platform_admin`,
  );
  return {
    currentTenant: r.rows[0]?.current_tenant ?? null,
    isPlatformAdmin: r.rows[0]?.is_platform_admin ?? null,
  };
}
