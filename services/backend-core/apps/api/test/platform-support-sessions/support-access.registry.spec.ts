/**
 * RTV-58 — every route a console session can reach has an explicit support-access class.
 *
 * Sweeps the real AppModule (no DB, no Redis). When it fails because a route is missing, add the
 * handler to `src/platform-support-sessions/support-access.registry.ts` in the class that fits
 * (in doubt: `never`).
 */
import "reflect-metadata";

import { Controller, Get, UseGuards, type Type } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";

import { AuthGuard } from "../../src/auth/auth.guard";
import { ConnectorAuthGuard } from "../../src/auth/connector-auth.guard";
import { DashboardAuthGuard } from "../../src/auth/dashboard-auth.guard";
import { PosOperatorAuthGuard } from "../../src/auth/pos-operator-auth.guard";
import { PosOperatorEnvelopeSaleGuard } from "../../src/auth/pos-operator-envelope-sale.guard";
import { DEVICE_ATTESTED_KEY, DEVICE_BEARER_KEY, IS_PUBLIC_KEY, OPERATOR_BEARER_KEY, Public } from "../../src/auth/route-auth";
import { SessionOnlyAdminGuard } from "../../src/auth/session-only-admin.guard";
import {
  SUPPORT_ACCESS_ENTRIES,
  supportAccessClass,
  type SupportAccessClass,
} from "../../src/platform-support-sessions/support-access.registry";
import { appControllers, bootDbLessApp, type DbLessApp } from "../_helpers/db-less-app";
import { controllerRoutes, type ControllerRoute } from "../_helpers/openapi-routes";

/** The global guard does not authenticate a console session on a route with one of these markers. */
const NOT_A_CONSOLE_ROUTE = [IS_PUBLIC_KEY, OPERATOR_BEARER_KEY, DEVICE_ATTESTED_KEY, DEVICE_BEARER_KEY];

/**
 * Route guards that refuse a console session. A guard missing here makes its routes count as
 * reachable, so a new one fails the sweep until it is reviewed.
 */
const SESSION_REFUSING_GUARDS: readonly unknown[] = [
  ConnectorAuthGuard,
  PosOperatorAuthGuard,
  PosOperatorEnvelopeSaleGuard,
];

/** Route guards that authenticate a console session themselves, whatever the marker says. */
const SESSION_GUARDS: readonly unknown[] = [AuthGuard, DashboardAuthGuard, SessionOnlyAdminGuard];

function acceptsConsoleSession(route: ControllerRoute): boolean {
  const guards = [route.controller, route.handler].flatMap(
    (target) => (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[] | undefined) ?? [],
  );
  if (guards.some((guard) => SESSION_GUARDS.includes(guard))) return true;
  // The handler's marker wins over the class's, as in FailClosedAuthGuard.
  const marked = NOT_A_CONSOLE_ROUTE.some(
    (key) => (Reflect.getMetadata(key, route.handler) ?? Reflect.getMetadata(key, route.controller)) === true,
  );
  return !marked && !guards.some((guard) => SESSION_REFUSING_GUARDS.includes(guard));
}

function consoleRoutes(controllers: ReadonlyArray<Type<unknown>>): ControllerRoute[] {
  return controllers.flatMap((c) => controllerRoutes(c)).filter(acceptsConsoleSession);
}

const ids = (routes: readonly ControllerRoute[]): string[] => [...new Set(routes.map((r) => r.id))].sort();

describe("support access registry (RTV-58)", () => {
  let booted: DbLessApp;
  let routes: ControllerRoute[];

  beforeAll(async () => {
    booted = await bootDbLessApp("support_access_registry");
    routes = consoleRoutes(appControllers(booted.app));
  }, 120_000);

  afterAll(async () => {
    await booted.close();
  });

  const entries = SUPPORT_ACCESS_ENTRIES.map(([key]) => key);

  it("every route that accepts a console session is listed in support-access.registry.ts (in doubt: `never`)", () => {
    expect(routes.length).toBeGreaterThan(250);
    const unclassified = ids(routes).filter((id) => !entries.includes(id));
    expect(unclassified).toEqual([]);
  });

  it("support-access.registry.ts names no route that is gone or takes no console session", () => {
    const known = ids(routes);
    const stale = entries.filter((key) => !known.includes(key));
    expect(stale).toEqual([]);
  });

  it("a key is what `handlerKey` returns at run time: the handler keeps its property name", () => {
    const renamed = routes.filter((r) => r.id !== `${r.controller.name}.${(r.handler as { name: string }).name}`);
    expect(ids(renamed)).toEqual([]);
  });

  it("no controller inherits a handler, which this sweep would not see", () => {
    const controllers = appControllers(booted.app);
    const derived = controllers.filter((c) => Object.getPrototypeOf(c.prototype) !== Object.prototype);
    expect(derived.map((c) => c.name)).toEqual([]);
  });

  it("gives each route exactly one class", () => {
    expect(entries.filter((key, i) => entries.indexOf(key) !== i)).toEqual([]);
  });

  it("two controllers never share a class name, so a key names one route", () => {
    const controllers = [...new Set(routes.map((r) => r.controller))];
    expect(new Set(controllers.map((c) => c.name)).size).toBe(controllers.length);
  });

  it("`view` holds reads only", () => {
    const writes = routes.filter((r) => supportAccessClass(r.id) === "view" && !r.key.startsWith("GET "));
    expect(ids(writes)).toEqual([]);
  });

  it("a route that is not listed is `never`", () => {
    expect(supportAccessClass("SomeNewController.create")).toBe("never");
    expect(supportAccessClass("constructor")).toBe("never");
  });

  it.each<[SupportAccessClass, string]>([
    ["never", "InvitationsController.invite"],
    ["never", "MembershipsController.update"],
    ["never", "PriceChangeSetsController.publish"],
    ["never", "InventoryController.createStockMovement"],
    ["never", "WriteOffApprovalsController.approveWriteOffRequest"],
    ["never", "WriteOffApprovalsController.setWriteOffLimit"],
    ["never", "PurchasingController.consoleCreateSupplierPayment"],
    ["never", "ConsoleForceActionsController.forceCloseShift"],
    ["never", "PairingCodesController.issue"],
    ["never", "ErpnextItemMapController.confirm"],
    ["never", "ErpnextProductReconciliationController.repair"],
    ["never", "SaleQuarantineOpsController.writeOff"],
    ["never", "PilotReleasesController.latest"],
    ["view", "ConsoleSalesController.list"],
    ["repair:tills", "DevicesController.revoke"],
    ["repair:sync", "SaleSyncOpsController.repair"],
    ["repair:connection", "ConnectorRegistrationController.rotate"],
    ["platform", "ContextController.switchTenant"],
  ])("%s: %s", (expected, key) => {
    expect(supportAccessClass(key)).toBe(expected);
  });

  it("the sweep sees a route with no marker or with a session guard, and skips a public and a connector one", () => {
    @Controller("probe")
    class ProbeController {
      @Get("console")
      console(): void {}

      @Get("public")
      @Public()
      open(): void {}

      @Get("marked")
      @Public()
      @UseGuards(SessionOnlyAdminGuard)
      marked(): void {}

      @Get("connector")
      @UseGuards(ConnectorAuthGuard)
      connector(): void {}
    }
    expect(ids(consoleRoutes([ProbeController]))).toEqual(["ProbeController.console", "ProbeController.marked"]);
  });
});
