/**
 * RTV-58 — `SUPPORT_ACCESS_MODE`: `off` by default, `report` counts, and
 * neither changes who is admitted. Docker-free. That the three callers pass
 * the real handler is proven in platform-support-sessions.http.integration.spec.ts.
 */
jest.mock("../../src/platform-support-sessions/support-session.lifecycle", () => ({
  withSupportSessionCtx: jest.fn(async (_pool: unknown, work: (client: unknown) => unknown) =>
    work({ query: jest.fn(async () => ({ rows: tenantRows })) }),
  ),
}));
jest.mock("../../src/platform-support-sessions/support-access.store", () => ({ hasActiveGrant: jest.fn() }));
jest.mock("../../src/platform-support-sessions/support-session.store", () => ({
  ...jest.requireActual("../../src/platform-support-sessions/support-session.store"),
  findLiveSupportSession: jest.fn(async () => null),
  recordCrossTenantAccess: jest.fn(async () => undefined),
}));

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Logger } from "@nestjs/common";
import { load } from "js-yaml";
import type { Pool } from "pg";

import * as metrics from "../../src/observability/metrics/support-access.metrics";
import { PlatformSupportSessionsModule } from "../../src/platform-support-sessions/platform-support-sessions.module";
import { hasActiveGrant } from "../../src/platform-support-sessions/support-access.store";
import { readSupportAccessMode } from "../../src/platform-support-sessions/support-access.mode";
import { SupportSessionGate, type GateRequest } from "../../src/platform-support-sessions/support-session.gate";
import {
  findLiveSupportSession,
  recordCrossTenantAccess,
} from "../../src/platform-support-sessions/support-session.store";

const TENANT = "00580000-0000-4000-8000-0000000000a1";
let tenantRows: Array<Record<string, unknown>> = [];

const request = (handler: string): GateRequest => ({
  authSessionId: "00580000-0000-4000-8000-00000000f002",
  userId: "00580000-0000-4000-8000-00000000f003",
  method: "GET",
  route: "/api/v1/things/:id",
  handler: () => handler,
  requestId: "rid-1",
});
const admit = (handler = "TenantsController.listMembers"): Promise<unknown> =>
  new SupportSessionGate({} as Pool).admit(TENANT, request(handler));

/** Let the detached grant lookup and its count finish. */
const settled = (): Promise<void> => new Promise((done) => setImmediate(done));

describe("SUPPORT_ACCESS_MODE", () => {
  const savedEnv = process.env;
  let record: jest.SpyInstance;

  beforeEach(() => {
    process.env = { ...savedEnv };
    delete process.env["SUPPORT_ACCESS_MODE"];
    tenantRows = [{ "?column?": 1 }];
    (findLiveSupportSession as jest.Mock).mockResolvedValue(null);
    (recordCrossTenantAccess as jest.Mock).mockResolvedValue(undefined);
    (hasActiveGrant as jest.Mock).mockReset().mockResolvedValue(false);
    record = jest.spyOn(metrics, "recordSupportAccessRequest").mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = savedEnv;
  });

  it.each([
    [undefined, "off", true],
    ["", "off", true],
    ["off", "off", true],
    [" Report ", "report", true],
    ["enforce", "off", false],
    ["true", "off", false],
  ])("%p reads as %s (recognised: %s)", (value, mode, recognised) => {
    expect(readSupportAccessMode({ SUPPORT_ACCESS_MODE: value })).toEqual({ mode, recognised });
  });

  it.each([undefined, "off", "enforce"])("%p counts nothing and admits", async (value) => {
    if (value !== undefined) process.env["SUPPORT_ACCESS_MODE"] = value;
    await expect(admit()).resolves.toBeNull();
    await settled();
    expect(record).not.toHaveBeenCalled();
    expect(hasActiveGrant).not.toHaveBeenCalled();
  });

  it.each([
    ["held", async () => true],
    ["none", async () => false],
    ["unknown", async () => Promise.reject(new Error("no such table"))],
  ])("report counts a view as %s and still admits", async (grant, lookup) => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    (hasActiveGrant as jest.Mock).mockImplementation(lookup);
    await expect(admit()).resolves.toBeNull();
    await settled();
    expect(record.mock.calls).toEqual([[{ class: "view", route: "/api/v1/things/:id", grant }]]);
  });

  it.each([
    ["DevicesController.revoke", "repair:tills", "tills"],
    ["SaleSyncOpsController.repair", "repair:sync", "sync"],
    ["ConnectorRegistrationController.rotate", "repair:connection", "connection"],
    ["TenantsController.listMembers", "view", "view"],
  ])("report looks up the grant %s needs", async (handler, supportClass, access) => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    (hasActiveGrant as jest.Mock).mockResolvedValue(true);
    await admit(handler);
    await settled();
    expect((hasActiveGrant as jest.Mock).mock.calls[0]!.slice(1)).toEqual([TENANT, request("").userId, access]);
    expect(record.mock.calls).toEqual([[{ class: supportClass, route: "/api/v1/things/:id", grant: "held" }]]);
  });

  it("report never waits for the grant lookup", async () => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    const release: Array<(held: boolean) => void> = [];
    (hasActiveGrant as jest.Mock).mockImplementation(() => new Promise((done) => release.push(done)));
    for (let i = 0; i < 4; i += 1) await expect(admit()).resolves.toBeNull();
    // Two lookups at once; the others are counted without one.
    expect(hasActiveGrant).toHaveBeenCalledTimes(2);
    expect(record.mock.calls.map(([attrs]) => attrs.grant)).toEqual(["unknown", "unknown"]);
    release.forEach((done) => done(true));
    await settled();
    await admit();
    expect(hasActiveGrant).toHaveBeenCalledTimes(3);
    release.at(-1)!(true);
    await settled();
  });

  it.each([
    ["NoSuchController.anything", "never"],
    ["ContextController.me", "platform"],
  ])("report counts %s as %s and still admits", async (handler, supportClass) => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    await expect(admit(handler)).resolves.toBeNull();
    expect(record.mock.calls).toEqual([[{ class: supportClass, route: "/api/v1/things/:id", grant: "not_checked" }]]);
    expect(hasActiveGrant).not.toHaveBeenCalled();
  });

  it("report never refuses: a failing counter still admits", async () => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    record.mockImplementation(() => {
      throw new Error("exporter down");
    });
    await expect(admit()).resolves.toBeNull();
    await settled();
  });

  it("report never refuses: a handler that can't be named still admits", async () => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    const unnamed = {
      ...request(""),
      handler: (): string => {
        throw new Error("no handler");
      },
    };
    await expect(new SupportSessionGate({} as Pool).admit(TENANT, unnamed)).resolves.toBeNull();
    expect(record).not.toHaveBeenCalled();
  });

  it("report counts only admitted requests: a missing tenant is refused as before", async () => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    tenantRows = [];
    await expect(admit()).rejects.toMatchObject({ response: { code: "support_session_required" } });
    expect(record).not.toHaveBeenCalled();
  });

  it("the monitoring agent's allowlist scrapes the counter", () => {
    const compose = load(readFileSync(resolve(__dirname, "../../../../docker-compose.prod.yml"), "utf8")) as {
      configs: { dd_openmetrics: { content: string } };
    };
    const conf = load(compose.configs.dd_openmetrics.content) as {
      instances: { namespace: string; metrics: string[] }[];
    };
    const patterns = conf.instances.find((i) => i.namespace === "dp2")?.metrics ?? [];
    expect(patterns.some((pattern) => new RegExp(pattern).test("support_access_request_total"))).toBe(true);
  });

  it.each([
    ["enforce", 1],
    ["report", 0],
    ["", 0],
  ])("boot with %p logs %i warning(s), without the value", (value, warnings) => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    process.env["SUPPORT_ACCESS_MODE"] = value;
    new PlatformSupportSessionsModule().onModuleInit();
    expect(warn).toHaveBeenCalledTimes(warnings);
    for (const [message] of warn.mock.calls) expect(String(message)).not.toContain("enforce");
  });
});
