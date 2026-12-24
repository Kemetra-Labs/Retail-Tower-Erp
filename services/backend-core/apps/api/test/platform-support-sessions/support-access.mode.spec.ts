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

describe("SUPPORT_ACCESS_MODE", () => {
  const savedEnv = process.env;
  let record: jest.SpyInstance;

  beforeEach(() => {
    process.env = { ...savedEnv };
    delete process.env["SUPPORT_ACCESS_MODE"];
    tenantRows = [{ "?column?": 1 }];
    (findLiveSupportSession as jest.Mock).mockResolvedValue(null);
    (recordCrossTenantAccess as jest.Mock).mockResolvedValue(undefined);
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
    expect(record).not.toHaveBeenCalled();
  });

  it.each([
    ["TenantsController.listMembers", "view"],
    ["NoSuchController.anything", "never"],
    ["ContextController.me", "platform"],
  ])("report counts %s as %s and still admits", async (handler, supportClass) => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    await expect(admit(handler)).resolves.toBeNull();
    expect(record.mock.calls).toEqual([[{ class: supportClass, route: "/api/v1/things/:id" }]]);
  });

  it("report never refuses: a failing counter still admits", async () => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    record.mockImplementation(() => {
      throw new Error("exporter down");
    });
    await expect(admit()).resolves.toBeNull();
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
