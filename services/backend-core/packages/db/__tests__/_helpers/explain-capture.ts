/**
 * RT-1768 — print `EXPLAIN (ANALYZE, BUFFERS)` of the statements production code really sends.
 *
 * `explainCapture(pool, label)` returns a Pool proxy to hand to the code under test (a service or a
 * repository that runs its SQL through `runWithTenantContext`). While the capture is armed, every
 * statement for which `label(sql)` returns a name is explained FIRST, on the same client and in the
 * same transaction as the real call, so the tenant and store GUCs, the role (the NOBYPASSRLS
 * `app_test`) and the bind values are exactly those of the real statement. The explain runs inside a
 * savepoint that is rolled back: `EXPLAIN ANALYZE` executes the statement, and a write (an UPDATE)
 * must neither happen twice nor be explained after the real write already changed the rows it
 * matches. The real statement then runs unchanged.
 *
 * Only statements sent inside a transaction can be captured (the savepoint needs one); every
 * `runWithTenantContext` caller qualifies. Each capture also records whether the session role
 * bypasses RLS, so a spec can prove the plan is the RLS plan.
 *
 * Not a spec file (no `.spec`), so Jest's testMatch ignores it.
 */
import type { Pool, PoolClient } from "pg";

export interface CapturedPlan {
  readonly label: string;
  /** The session role the statement ran as. */
  readonly role: string;
  /** `rolbypassrls OR rolsuper` of that role: false means RLS was in force. */
  readonly bypassRls: boolean;
  /** The text plan, one line per row of `EXPLAIN (ANALYZE, BUFFERS)`. */
  readonly plan: string;
}

export interface ExplainCapture {
  /** Hand this to the code under test instead of the real pool. */
  readonly pool: Pool;
  /** Plans captured so far, in statement order. */
  readonly plans: CapturedPlan[];
  /** Explain matching statements until `disarm()`. */
  arm(): void;
  disarm(): void;
}

type QueryFn = (text: unknown, values?: unknown, ...rest: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

const SAVEPOINT = "rt1768_explain";

export function explainCapture(real: Pool, label: (sql: string) => string | null): ExplainCapture {
  const plans: CapturedPlan[] = [];
  let armed = false;
  const wrapped = new WeakSet<PoolClient>();

  const explain = async (query: QueryFn, name: string, text: string, values: unknown): Promise<void> => {
    await query(`SAVEPOINT ${SAVEPOINT}`);
    try {
      const who = await query(
        `SELECT current_user::text AS role, (rolbypassrls OR rolsuper) AS bypass FROM pg_roles WHERE rolname = current_user`,
      );
      const result = await query(`EXPLAIN (ANALYZE, BUFFERS) ${text}`, values);
      plans.push({
        label: name,
        role: String(who.rows[0]?.["role"]),
        bypassRls: who.rows[0]?.["bypass"] === true,
        plan: result.rows.map((r) => String(r["QUERY PLAN"])).join("\n"),
      });
    } finally {
      await query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
      await query(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    }
  };

  const wrap = (client: PoolClient): PoolClient => {
    // A pool hands the same client out again: wrap it once, or the wrappers nest.
    if (wrapped.has(client)) return client;
    wrapped.add(client);
    const query = client.query.bind(client) as QueryFn;
    (client as unknown as { query: unknown }).query = (text: unknown, ...args: unknown[]) => {
      // Callback calls (pg-pool's pool.query) and non-string configs pass straight through.
      const name = armed && typeof text === "string" && !args.some((a) => typeof a === "function") ? label(text) : null;
      if (name === null) return query(text, ...args);
      return explain(query, name, text as string, args[0]).then(() => query(text, args[0]));
    };
    return client;
  };

  const pool = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "connect") return async () => wrap(await target.connect());
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });

  return {
    pool,
    plans,
    arm: () => {
      armed = true;
    },
    disarm: () => {
      armed = false;
    },
  };
}

/** Median / p95 / max of a list of timings in ms, formatted for the evidence block. */
export function timingSummary(ms: readonly number[]): string {
  if (ms.length === 0) return "n=0";
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (q: number): string => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!.toFixed(2);
  return `n=${sorted.length} min=${at(0)} p50=${at(0.5)} p95=${at(0.95)} max=${at(1)} ms`;
}
