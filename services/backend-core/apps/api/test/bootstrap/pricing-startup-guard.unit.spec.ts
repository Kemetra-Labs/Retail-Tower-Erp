/**
 * RTV-21 (C1) — the API's `bootstrap()` runs the pricing startup guard before Nest creates any
 * provider, so a refusal means no pool, no scheduler and no listener. The guard's own rules are
 * proven in packages/db/__tests__/helpers/pricing-startup-guard.spec.ts.
 */
jest.mock("../../src/instrumentation", () => ({}));
jest.mock("../../src/app.module", () => ({ AppModule: class AppModule {} }));
jest.mock("@data-pulse-2/db", () => ({
  ...jest.requireActual<typeof import("@data-pulse-2/db")>("@data-pulse-2/db"),
  assertPricingAuthoritySupported: jest.fn(),
}));

import { assertPricingAuthoritySupported } from "@data-pulse-2/db";
import { NestFactory } from "@nestjs/core";

import { bootstrap } from "../../src/main";

const guard = jest.mocked(assertPricingAuthoritySupported);

describe("api bootstrap — pricing startup guard (RTV-21)", () => {
  const original = process.env["DATABASE_URL"];
  let create: jest.SpyInstance;

  beforeEach(() => {
    process.env["DATABASE_URL"] = "postgres://app@db.test/app";
    create = jest.spyOn(NestFactory, "create").mockRejectedValue(new Error("nest reached"));
  });

  afterEach(() => {
    if (original === undefined) delete process.env["DATABASE_URL"];
    else process.env["DATABASE_URL"] = original;
  });

  it("never creates the Nest application when the guard refuses", async () => {
    guard.mockRejectedValue(new Error("pricing startup guard: refused"));
    await expect(bootstrap()).rejects.toThrow("pricing startup guard: refused");
    expect(guard).toHaveBeenCalledWith("postgres://app@db.test/app");
    expect(create).not.toHaveBeenCalled();
  });

  it("goes on to create it when the guard passes", async () => {
    guard.mockResolvedValue({ outcome: "checked", tenants: 1 });
    await expect(bootstrap()).rejects.toThrow("nest reached");
    expect(create).toHaveBeenCalledTimes(1);
  });
});
