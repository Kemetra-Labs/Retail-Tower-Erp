/**
 * RTV-128: the alerts a shop needs before it opens, and the one place that says which server they watch.
 *
 * Datadog has no local evaluator, so this pins the definitions: disk space, the age of both backups, database changes
 * waiting to be copied, and a silent Connector. Each also alerts when its data stops. `apply.mjs --env pilot` points
 * every definition at the shop's label.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import { ConnectorHealthHeartbeatController } from "../../src/connector-health/connector-health.controller";

const serviceRoot = resolve(__dirname, "..", "..", "..", "..");
const datadog = resolve(serviceRoot, "deploy", "datadog");

interface Monitor {
  key: string;
  type: string;
  query: string;
  message: string;
  priority: number;
  tags: string[];
  options: { thresholds: { critical: number }; notify_no_data: boolean; no_data_timeframe: number };
}
const monitors = JSON.parse(readFileSync(resolve(datadog, "monitors.json"), "utf8")) as Monitor[];
const monitor = (key: string): Monitor => {
  const found = monitors.filter((m) => m.key === key);
  expect(found).toHaveLength(1);
  return found[0]!;
};

const apply = (...args: string[]) => {
  const env = { PATH: process.env["PATH"], ALERT_RECIPIENTS: "a@example.test" };
  const run = spawnSync(process.execPath, [resolve(datadog, "apply.mjs"), "--dry-run", ...args], { encoding: "utf8", env });
  return { status: run.status, out: run.stdout, err: run.stderr };
};

describe("RTV-128: the shop's alerts", () => {
  it.each([
    ["p1-disk-space", "avg(last_15m):max:system.disk.in_use{env:staging,!device:/dev/loop*} by {host} > 0.85"],
    ["p1-backup-postgres-late", "min(last_15m):max:rt.backup.age_seconds{env:staging,service:backup-postgres} > 93600"],
    ["p1-backup-postgres-monthly-late", "min(last_15m):max:rt.backup.age_seconds{env:staging,service:backup-postgres-monthly} > 2764800"],
    ["p1-backup-erpnext-late", "min(last_15m):max:rt.backup.age_seconds{env:staging,service:backup-erpnext} > 10800"],
    ["p1-backup-postgres-changes-waiting", "min(last_15m):max:rt.backup.wal_waiting_seconds{env:staging,service:backup-postgres} > 900"],
  ])("%s watches its value and alerts when the value stops arriving", (key, query) => {
    const m = monitor(key);
    expect(m.query).toBe(query);
    expect(Number(/> ([\d.]+)$/.exec(query)![1])).toBe(m.options.thresholds.critical);
    expect(m.options.notify_no_data).toBe(true);
    expect(m.options.no_data_timeframe).toBeGreaterThanOrEqual(30); // twice the window
    expect(m.priority).toBe(1);
  });

  // The ERPNext check belongs to the Connector: its own test pins the same name and service.
  it("the PostgreSQL values are the ones the server's check sends", () => {
    const source = readFileSync(resolve(serviceRoot, "deploy/shop/postgres/backup_check.py"), "utf8");
    const watched = monitors.flatMap((m) => /(rt\.backup\.\w+)\{.*service:(backup-postgres[\w-]*)\}/.exec(m.query)?.slice(1, 3).join('", "') ?? []);
    expect(watched).toHaveLength(3);
    for (const pair of watched) expect(source).toContain(`("${pair}", `);
  });

  it("p1-connector-stale counts the heartbeats Backend-Core accepted, and missing data is zero", () => {
    const heartbeat = ConnectorHealthHeartbeatController.prototype.heartbeat;
    const path = (target: object): string => Reflect.getMetadata(PATH_METADATA, target) as string;
    expect(Reflect.getMetadata(METHOD_METADATA, heartbeat)).toBeDefined();
    const route = `/${path(ConnectorHealthHeartbeatController)}/${path(heartbeat)}`;
    expect(monitor("p1-connector-stale").query).toBe(
      `sum(last_15m):default_zero(sum:dp2.http_request_count.count{env:staging,service:backend-api,route:${route},status_class:2xx}.as_count()) < 1`,
    );
  });

  it("the messages carry only the recipient placeholder", () => {
    const own = monitors.filter((m) => m.tags.includes("rt:rtv-128"));
    expect(own).toHaveLength(6);
    for (const m of own) {
      expect(m.message).toContain("__ALERT_RECIPIENTS__");
      expect(m.message).not.toMatch(/@[\w.-]/);
    }
  });

  it("follows the server's label: staging by default, pilot for the shop, nothing else", () => {
    const lab = apply();
    expect(lab.status).toBe(0);
    expect(lab.out).toContain("env:staging");
    expect(lab.out).not.toContain("env:pilot");
    const shop = apply("--env", "pilot");
    expect(shop.status).toBe(0);
    expect(shop.out).not.toContain("env:staging");
    for (const m of monitors) expect(shop.out).toContain(`monitor ${m.key}: `);
    expect(shop.out.split("\n").filter((l) => l.startsWith("[DRY] monitor") && l.includes("env:pilot"))).toHaveLength(monitors.length);
    for (const wrong of [["--env", "production"], ["--env"], ["--env=pilot"], ["pilot"]]) {
      const refused = apply(...wrong);
      expect(refused.status).toBe(1);
      expect(refused.out).toBe("");
    }
  });
});
