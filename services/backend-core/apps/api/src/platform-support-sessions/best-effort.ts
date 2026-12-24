/** Work inside the caller's transaction that must never fail it or hold it up (RTV-58). */
import type { PoolClient } from "pg";

/** Why the work was not done: its own reason, or the SQLSTATE of the failure. */
export type Failure = string;

/** Run `work` in a savepoint. A failure undoes only the work and is returned, never thrown. */
export async function bestEffort(client: PoolClient, work: () => Promise<Failure | null>): Promise<Failure | null> {
  await client.query("SAVEPOINT support_access_best_effort");
  try {
    // A stuck row must not hold the caller up.
    await client.query("SET LOCAL lock_timeout = '2s'");
    const failure = await work();
    await client.query("SET LOCAL lock_timeout TO DEFAULT");
    await client.query("RELEASE SAVEPOINT support_access_best_effort");
    return failure;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT support_access_best_effort");
    return (err as { code?: string } | null)?.code ?? "unknown";
  }
}
