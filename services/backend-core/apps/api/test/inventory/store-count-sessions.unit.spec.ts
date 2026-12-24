/**
 * RT-1453, RTV-32: the `inventory` store Count Sessions port (DB-less, a recording fake client).
 *
 * Store deletion asks this port for the open Count Sessions of a store instead of naming `count_sessions`.
 * The guard count has no cap; the list is capped and by id. The rule itself is tested on Postgres in
 * `count-sessions/count-repair.db.spec.ts`.
 */
import type { PoolClient } from "pg";

import { countOpenCountSessionsOfStore, listOpenCountSessionsOfStore } from "../../src/inventory";

const STORE = "0e170000-0000-4000-8000-0000000a5001";

/** Answers the reads in the order given: the sessions before approval, the unanswered work items, then the list. */
function fakeClient(...answers: Record<string, unknown>[][]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: answers[calls.length - 1] ?? [] };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

describe("countOpenCountSessionsOfStore", () => {
  it("counts each session once, before approval or waiting for ERPNext, with no row cap", async () => {
    const f = fakeClient(
      [{ id: "s-2" }, { id: "s-1" }],
      [{ id: "i-1", count_session_id: "s-3" }, { id: "i-2", count_session_id: "s-3" }, { id: "i-3", count_session_id: "s-1" }],
    );
    await expect(countOpenCountSessionsOfStore(f.client, STORE)).resolves.toBe(3);
    expect(f.calls.map((c) => c.params[0])).toEqual([STORE, STORE]);
    expect(f.calls.some((c) => /LIMIT/i.test(c.sql))).toBe(false);
  });

  it("reads the session states before the work items, so an approval in between is not missed", async () => {
    const f = fakeClient();
    await expect(countOpenCountSessionsOfStore(f.client, STORE)).resolves.toBe(0);
    expect(f.calls[0]!.sql).toContain("FROM count_sessions");
    expect(f.calls[1]!.sql).toContain("FROM erpnext_posting_status");
  });
});

describe("listOpenCountSessionsOfStore", () => {
  it("lists open sessions by id, capped, and names the session and its state", async () => {
    const f = fakeClient(
      [{ id: "s-1" }],
      [{ id: "i-1", count_session_id: "s-2" }],
      [
        { id: "s-1", state: "open" },
        { id: "s-2", state: "needs_attention" },
      ],
    );
    const list = await listOpenCountSessionsOfStore(f.client, STORE, 200);
    expect(list).toEqual([
      { sessionId: "s-1", status: "open" },
      { sessionId: "s-2", status: "needs_attention" },
    ]);
    expect(f.calls[2]!.params).toEqual([["s-1", "s-2"], 200]);
    expect(f.calls[2]!.sql).toMatch(/ORDER BY id LIMIT \$2/);
  });
});
