/**
 * RT-1738 — lab-02 Postgres private-address listener alert.
 *
 * On 2026-12-08 (RT-1244) Postgres on lab-02 lost its private-address listener
 * after an unattended-upgrade restart and kept only 127.0.0.1, so the Datadog
 * postgres check (which connects to 127.0.0.1) stayed OK for ~5 hours. This
 * monitor watches the lab-02 agent's tcp_check to the private address instead.
 * Datadog has no local evaluator, so this spec pins the definition:
 *   - it is a P1 service check on `tcp.can_connect`, scoped by OBS-1 tags only;
 *   - it alerts on 2 of the last 3 failed runs and on missing data;
 *   - the message carries only the recipient placeholder (no addresses).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const serviceRoot = resolve(__dirname, "..", "..", "..", "..");
const MONITOR_ID = "p1-lab02-postgres-listener";
const ALLOWED_QUERY_TAGS = new Set(["env", "service", "version", "route", "status_class", "host"]);

interface Monitor {
  key: string;
  type: string;
  query: string;
  message: string;
  priority: number;
  tags: string[];
  options: {
    thresholds: { critical: number; ok: number };
    notify_no_data: boolean;
    no_data_timeframe: number;
  };
}

function loadMonitor(): Monitor {
  const monitors = JSON.parse(
    readFileSync(resolve(serviceRoot, "deploy", "datadog", "monitors.json"), "utf8"),
  ) as Monitor[];
  const found = monitors.filter((m) => m.key === MONITOR_ID);
  expect(found).toHaveLength(1);
  return found[0]!;
}

const QUERY_SHAPE = /^"tcp\.can_connect"\.over\(([^)]*)\)\.by\("host"\)\.last\((\d+)\)\.count_by_status\(\)$/;

describe("RT-1738: p1-lab02-postgres-listener monitor", () => {
  const monitor = loadMonitor();

  it("is a P1 service check on the lab-02 tcp_check, scoped by OBS-1 tags", () => {
    expect(monitor.type).toBe("service check");
    expect(monitor.priority).toBe(1);
    const m = QUERY_SHAPE.exec(monitor.query);
    expect(m).not.toBeNull();
    const scopes = m![1]!.split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
    expect(scopes).toEqual(["env:staging", "host:retail-tower-lab-02"]);
    for (const scope of scopes) expect(ALLOWED_QUERY_TAGS.has(scope.split(":")[0]!)).toBe(true);
    expect(Number(m![2])).toBe(3);
  });

  it("alerts on 2 failed runs of the last 3 and on missing data", () => {
    expect(monitor.options.thresholds).toEqual({ ok: 1, critical: 2 });
    expect(monitor.options.notify_no_data).toBe(true);
    expect(monitor.options.no_data_timeframe).toBeLessThanOrEqual(5);
  });

  it("follows the alert policy: recipient placeholder only, managed tags", () => {
    expect(monitor.message).toContain("__ALERT_RECIPIENTS__");
    expect(monitor.message).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    // No private host address in the repo (the loopback address in the runbook hint is fine).
    expect(monitor.message).not.toMatch(/\b(10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(monitor.tags).toEqual(expect.arrayContaining(["env:staging", "priority:p1", "managed-by:deploy-datadog"]));
  });
});
