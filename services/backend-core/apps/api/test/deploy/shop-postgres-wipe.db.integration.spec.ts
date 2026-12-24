/**
 * RTV-128: `deploy/shop/postgres/wipe.sh` on a throwaway PostgreSQL 16. It can put a shop's whole database aside, so
 * every reason to refuse is pinned here. `selftest.sh` runs it after a real backup and drill; CI has no pgBackRest.
 */
import { resolve } from "node:path";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";

const DIR = resolve(__dirname, "..", "..", "..", "..", "deploy", "shop", "postgres");

describe("wipe.sh", () => {
  let pg: StartedPostgreSqlContainer;

  const sh = async (script: string, env: Record<string, string> = {}) => {
    const run = await pg.exec(["bash", "-c", script], { env: { PGUSER: "postgres", RT_DRILL_RECORD: "/tmp/drill", RT_RIGHTS_DIR: "/tmp", ...env } });
    return { code: run.exitCode, out: run.output.trim() };
  };
  const sql = async (statement: string, db = "rtlab") => {
    const run = await sh(`psql -XAtq -v ON_ERROR_STOP=1 -d ${db} -c "$SQL"`, { SQL: statement });
    expect({ statement, code: run.code, out: run.code === 0 ? "" : run.out }).toEqual({ statement, code: 0, out: "" });
    return run.out;
  };
  const drill = (at: string, rows: string, db = "rtlab") => sh(`printf 'at=%s\\ndb=${db}\\nrows=${rows}\\n' "$(( $(date +%s) - ${at} ))" > /tmp/drill`);
  const apply = (sentence = "wipe rtlab with 2 sales on $(hostname)") => sh(`echo "${sentence}" | bash /shop/wipe.sh --apply`);
  const untouched = async () => {
    expect(await sql("SELECT count(*) FROM sales")).toBe("2");
    expect(await sql("SELECT string_agg(datname, ',') FROM pg_database WHERE datname LIKE 'rtlab%'", "postgres")).toBe("rtlab");
  };

  beforeAll(async () => {
    pg = await new PostgreSqlContainer("postgres:16-alpine").withDatabase("rtlab").withUsername("postgres").start();
    await pg.copyDirectoriesToContainer([{ source: DIR, target: "/shop" }]);
    await sql("CREATE ROLE shop_app; CREATE TABLE sales (id int); CREATE TABLE other (id int)");
    await sql("INSERT INTO sales VALUES (1), (2); INSERT INTO other VALUES (1); GRANT SELECT ON sales TO shop_app");
  }, 120_000);
  afterAll(async () => { await pg?.stop(); });

  it("changes nothing without --apply, and says what is missing", async () => {
    const run = await sh("bash /shop/wipe.sh");
    expect(run.code).toBe(0);
    expect(run.out).toContain("rows=3 sales=2");
    expect(run.out).toContain("missing: a restore drill of the last 24 hours");
    expect(run.out).toMatch(/dry run: nothing was changed$/);
    await untouched();
  });

  it.each([
    ["no drill", () => sh("rm -f /tmp/drill"), "a restore drill of the last 24 hours"],
    ["a drill of yesterday", () => drill("86500", "3"), "a restore drill of the last 24 hours"],
    ["a drill that read other rows", () => drill("60", "2"), "read back these 3 rows"],
    ["a drill of another database", () => drill("60", "3", "postgres"), "read back these 3 rows"],
  ])("refuses with %s", async (_name, prepare, reason) => {
    await prepare();
    const run = await apply();
    expect(run.code).toBe(1);
    expect(run.out).toContain(reason);
    await untouched();
  });

  it("refuses while something is connected, and at any other sentence", async () => {
    await drill("60", "3");
    // Its own exec, not `&`: an orphan goes to PID 1, which is PostgreSQL, and that restarts itself when psql exits 2.
    const held = sh("psql -d rtlab -c 'SELECT pg_sleep(60)'");
    const sleeping = "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SELECT pg_sleep%'";
    for (let i = 0; i < 50 && (await sql(sleeping, "postgres")) !== "1"; i += 1) await new Promise((r) => setTimeout(r, 100));
    const busy = await apply();
    expect(busy.code).toBe(1);
    expect(busy.out).toContain("1 connection(s) to rtlab to end");
    await sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE 'SELECT pg_sleep%' AND pid <> pg_backend_pid()", "postgres");
    expect((await held).out).toContain("terminating connection due to administrator command");
    for (const wrong of ["", "yes", "wipe rtlab with 1 sales on $(hostname)"]) {
      const run = await apply(wrong);
      expect(run.code).toBe(1);
      expect(run.out).toContain("that is not the sentence; nothing was changed");
    }
    await untouched();
  });

  it("with everything in place it leaves an empty database, the old one closed, and its rights in a file", async () => {
    const run = await apply();
    expect(run).toMatchObject({ code: 0 });
    expect(await sql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")).toBe("0");
    const [old, open] = (await sql("SELECT datname, datallowconn FROM pg_database WHERE datname LIKE 'rtlab_before%'", "postgres")).split("|");
    expect(open).toBe("f");
    await sql("CREATE TABLE sales (id int); CREATE TABLE other (id int)");
    await sh(`psql -d rtlab -v ON_ERROR_STOP=1 -q -1 -f /tmp/${old}-rights.sql`);
    expect(await sql("SELECT has_table_privilege('shop_app', 'sales', 'SELECT'), has_table_privilege('shop_app', 'other', 'SELECT')")).toBe("t|f");
    expect((await apply()).code).toBe(1); // the drill counts once
  });
});
