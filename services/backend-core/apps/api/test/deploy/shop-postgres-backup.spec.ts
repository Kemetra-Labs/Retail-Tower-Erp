/**
 * RTV-128 — the scheduled PostgreSQL backup of the shop server (`deploy/shop/postgres/`).
 *
 * The backup and restore themselves are proven by `deploy/shop/postgres/selftest.sh` on a real PostgreSQL 16 with
 * pgBackRest, which the CI image does not have. This spec pins what a wrong edit would silently lose:
 *   - the off-server copy is encrypted, kept 35 days with every change in between, and once a month for 12 months;
 *   - the committed files hold no secret;
 *   - the check sends a late age, and sends NOTHING when it cannot tell, so the no-data alert fires.
 */
import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = resolve(__dirname, "..", "..", "..", "..", "deploy", "shop", "postgres");
const read = (name: string): string => readFileSync(join(dir, name), "utf8");

function ini(text: string): Map<string, string> {
  const pairs = text.split("\n").filter((l) => /^[a-z]/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2) as [string, string]);
  return new Map(pairs.map(([k, v]) => [k.trim(), v.trim()]));
}

describe("pgBackRest configuration", () => {
  const conf = ini(read("pgbackrest.conf.example"));

  it.each(["repo1", "repo2"])("%s is an encrypted copy off the server, and holds no real secret", (repo) => {
    expect(conf.get(`${repo}-type`)).toBe("s3");
    expect(conf.get(`${repo}-cipher-type`)).toBe("aes-256-cbc");
    for (const secret of ["cipher-pass", "s3-key", "s3-key-secret"]) expect(conf.get(`${repo}-${secret}`)).toBe("CHANGE_ME");
  });

  it("keeps 35 days with every change, and 12 monthly copies in a separate path", () => {
    expect([conf.get("repo1-retention-full-type"), conf.get("repo1-retention-full")]).toEqual(["time", "35"]);
    expect([conf.get("repo2-retention-full-type"), conf.get("repo2-retention-full")]).toEqual(["count", "12"]);
    expect(conf.get("repo1-path")).not.toBe(conf.get("repo2-path"));
  });

  it("ships every change within 5 minutes", () => {
    const pg = ini(read("90-rt-backup.conf"));
    expect(pg.get("archive_mode")).toBe("on");
    expect(pg.get("archive_timeout")).toBe("300");
    expect(pg.get("archive_command")).toBe("'pgbackrest --stanza=shop archive-push %p'");
  });

  it("runs every day, every month and checks every 5 minutes", () => {
    expect(read("systemd/rt-pg-backup-daily.timer")).toMatch(/OnCalendar=\*-\*-\* .*UTC\nPersistent=true[\s\S]*Unit=rt-pg-backup@1\.service/);
    expect(read("systemd/rt-pg-backup-monthly.timer")).toMatch(/OnCalendar=\*-\*-01 .*UTC\nPersistent=true[\s\S]*Unit=rt-pg-backup@2\.service/);
    expect(read("systemd/rt-pg-backup-check.timer")).toContain("OnCalendar=*:0/5");
  });
});

const NOW = 1_800_000_000;
const info = (backups: { stop: number; repo?: number; error?: boolean }[]): string =>
  JSON.stringify([
    { name: "shop", backup: backups.map((b) => ({ timestamp: { start: b.stop - 60, stop: b.stop }, database: { "repo-key": b.repo ?? 1 }, error: b.error ?? false })) },
  ]);

/** Runs the check with stand-ins for pgbackrest and psql; returns the datagrams the Datadog agent would get. */
async function check(pgbackrest: string, psql: string): Promise<{ code: number; sent: string[] }> {
  const bin = mkdtempSync(join(tmpdir(), "rt-pg-check-"));
  for (const [name, body] of [["pgbackrest", pgbackrest], ["psql", psql]] as const) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const agent = createSocket("udp4");
  const sent: string[] = [];
  agent.on("message", (m) => sent.push(m.toString()));
  await new Promise<void>((done) => agent.bind(0, "127.0.0.1", done));
  const code = await new Promise<number>((done) => {
    execFile(
      "python3",
      [join(dir, "backup_check.py")],
      { env: { PATH: `${bin}:${process.env["PATH"]}`, RT_NOW: String(NOW), RT_STATSD_PORT: String((agent.address() as AddressInfo).port) } },
      (err) => done(err ? Number(err.code ?? 1) : 0),
    );
  });
  await new Promise((done) => setTimeout(done, 100));
  agent.close();
  return { code, sent: sent.flatMap((m) => m.split("\n")).sort() };
}

describe("backup_check.py", () => {
  it("sends the age of the newest good daily and monthly backup and of the oldest change still waiting to be copied", async () => {
    const body = info([{ stop: NOW - 90_000 }, { stop: NOW - 3_600 }, { stop: NOW - 60, error: true }, { stop: NOW - 86_400, repo: 2 }]);
    expect(await check(`echo '${body}'`, "echo 'on|420'")).toEqual({
      code: 0,
      sent: ["rt.backup.age_seconds:3600|g|#service:backup-postgres", "rt.backup.age_seconds:86400|g|#service:backup-postgres-monthly", "rt.backup.wal_waiting_seconds:420|g|#service:backup-postgres"],
    });
  });

  it("still sends the rest, and fails, when there is no monthly backup", async () => {
    const { code, sent } = await check(`echo '${info([{ stop: NOW - 60 }])}'`, "echo 'on|0'");
    expect(code).toBe(1);
    expect(sent).toEqual(["rt.backup.age_seconds:60|g|#service:backup-postgres", "rt.backup.wal_waiting_seconds:0|g|#service:backup-postgres"]);
  });

  it.each([
    ["there is no good backup", `echo '${info([{ stop: NOW - 60, error: true }])}'`, "echo 'on|0'", "wal_waiting"],
    ["the store cannot be read", "exit 1", "echo 'on|0'", "wal_waiting"],
    ["change shipping is switched off", `echo '${info([{ stop: NOW - 60 }])}'`, "echo 'off|0'", "age_seconds"],
    ["the database does not answer", `echo '${info([{ stop: NOW - 60 }])}'`, "exit 2", "age_seconds"],
  ])("sends only what it knows, and fails, when %s", async (_name, pgbackrest, psql, only) => {
    const { code, sent } = await check(pgbackrest, psql);
    expect(code).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(only);
  });
});
