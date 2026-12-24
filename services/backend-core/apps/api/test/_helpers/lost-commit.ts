/**
 * RTV-76 — break one COMMIT of the code under test, on real Postgres.
 *
 *   - `lose`: Postgres commits, but the answer never arrives: the caller gets node-postgres' connection error.
 *   - `refuse`: Postgres rolls back and says so, as it does for a serialization failure or a deferred constraint.
 *
 * The COMMIT is the one of the first transaction that runs a statement containing `marker`, so the transactions of the
 * idempotency claim, the session lookup and the guards are left alone.
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import { Client } from "pg";

type Query = (this: Client, ...args: unknown[]) => unknown;

export interface BrokenCommit {
  /** How many COMMITs were broken: 1 once the marked transaction ended. */
  broken(): number;
  restore(): void;
}

export function breakCommitOnce(kind: "lose" | "refuse", marker: string): BrokenCommit {
  const real = Client.prototype.query as unknown as Query;
  const marked = new WeakSet<Client>();
  let broken = 0;
  const spy = jest.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
    const first = args[0];
    const text = typeof first === "string" ? first : ((first as { text?: string } | null)?.text ?? "");
    if (text.includes(marker)) marked.add(this);
    if (broken === 0 && marked.has(this) && text === "COMMIT") {
      broken += 1;
      return kind === "lose" ? commitThenDrop(real, this) : refuseCommit(real, this);
    }
    return real.apply(this, args);
  } as never);
  return { broken: () => broken, restore: () => spy.mockRestore() };
}

async function commitThenDrop(real: Query, client: Client): Promise<never> {
  await real.call(client, "COMMIT");
  throw new Error("Connection terminated unexpectedly");
}

async function refuseCommit(real: Query, client: Client): Promise<never> {
  await real.call(client, "ROLLBACK");
  throw Object.assign(new Error("could not serialize access"), { code: "40001", severity: "ERROR" });
}
