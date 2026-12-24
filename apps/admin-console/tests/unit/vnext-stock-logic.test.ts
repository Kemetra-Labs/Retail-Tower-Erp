import type { CountSessionsReadinessBoundary } from "@/lib/count-session-queries";
import { allowedLink } from "@/next/links";
import {
  countsAudience,
  groupBlockers,
  parseCountsSetting,
  resolveOf,
  subjectOf,
} from "@/next/stock/logic";
import { describe, expect, test } from "vitest";

/** RT-1733 AC3: the pure rules of the Counts view (D3 links, D4 audience). */
const DEVICE = "0f8fad5b-d9cb-469f-a165-70867728950e";
type B = CountSessionsReadinessBoundary;
const b = (code: B["code"], over: Partial<B> = {}): B =>
  ({ code, storeId: null, message: "server english", ...over }) as B;

describe("who gets the readiness (D4, mirrors RT-1730)", () => {
  test.each([
    ["owner", "all", "full"],
    ["tenant_admin", "all", "full"],
    ["owner", "specific", "onoff"],
    ["tenant_admin", "specific", "onoff"],
    ["owner", undefined, "onoff"],
    ["store_manager", "all", "onoff"],
    ["store_manager", "specific", "onoff"],
    ["store_staff", "all", "none"],
    [null, "all", "none"],
  ] as const)("%s with %s access is %s", (role, access, expected) => {
    expect(countsAudience(role, access)).toBe(expected);
  });
});

describe("parseCountsSetting", () => {
  const withReadiness = {
    enabled: false,
    changedAt: "2026-12-01T10:00:00Z",
    changedBy: null,
    readinessMet: false,
    unmetReadiness: [{ code: "connector_not_seen", storeId: null, message: "x" }],
  };
  test("the full audience gets the unmet list", () => {
    const s = parseCountsSetting(withReadiness, "full");
    expect(s?.unmet?.map((u) => u.code)).toEqual(["connector_not_seen"]);
    expect(s?.enabled).toBe(false);
  });
  test("a limited reader sees on/off only, even if the response carried readiness fields", () => {
    expect(parseCountsSetting(withReadiness, "onoff")).toEqual({
      enabled: false,
      changedAt: "2026-12-01T10:00:00Z",
      unmet: null,
    });
  });
  test("a withheld list for the full audience shows on/off only, never an empty list", () => {
    expect(parseCountsSetting({ enabled: true, unmetReadiness: null }, "full")?.unmet).toBeNull();
  });
  test("a malformed body or entry is an error, never half a list", () => {
    expect(parseCountsSetting({ unmetReadiness: [] }, "full")).toBeUndefined();
    expect(parseCountsSetting({ enabled: "yes" }, "onoff")).toBeUndefined();
    expect(
      parseCountsSetting(
        { enabled: false, unmetReadiness: [{ code: "no_live_store", storeId: null }, { code: 3 }] },
        "full",
      ),
    ).toBeUndefined();
    expect(parseCountsSetting(null, "full")).toBeUndefined();
  });
});

describe("blocker to resolve target (D3), every code", () => {
  test("a barrier with a device subject links to the till's page", () => {
    expect(resolveOf(b("store_barrier_unprovable", { subject: { deviceId: DEVICE } }))).toEqual({
      kind: "device",
      to: `/next/network/devices/${DEVICE}`,
    });
  });
  test("a barrier with a warehouse subject links to Books > Links (RT-1787)", () => {
    expect(
      resolveOf(b("store_barrier_unprovable", { subject: { warehouseRef: "Main - X" } })),
    ).toEqual({
      kind: "mappings",
      to: "/next/books/links",
    });
  });
  test("an unmapped store links to Books > Links (static, D3; RT-1787)", () => {
    expect(resolveOf(b("store_warehouse_unmapped"))).toEqual({
      kind: "mappings",
      to: "/next/books/links",
    });
  });
  test.each([
    "connector_not_seen",
    "connector_version_unlisted",
    "erp_back_dated_role_unverified",
    "erp_timezone_unreported",
  ] as const)("%s links to the ERP connection status as evidence only", (code) => {
    expect(resolveOf(b(code))).toEqual({ kind: "connector", to: "/erp-connection" });
  });
  test("a store on another time zone links to its own time zone panel, where Stores opens (RTV-44)", () => {
    const to = "/next/network/stores/s1?panel=store-timezone";
    expect(resolveOf(b("store_timezone_mismatch", { storeId: "s1" }))).toEqual({
      kind: "timezone",
      to,
    });
    expect(allowedLink(to, new Set(["/stores"]))).toBe(to);
    expect(allowedLink(to, new Set())).toBeNull();
  });
  test("an unknown ERPNext zone name is fixed in ERPNext: no link", () => {
    expect(resolveOf(b("erp_timezone_unrecognised"))).toEqual({ kind: "none" });
  });
  test("no live store has no link", () => {
    expect(resolveOf(b("no_live_store"))).toEqual({ kind: "none" });
  });
  test("a malformed or missing subject gives no link, never a wrong one", () => {
    for (const subject of [
      undefined,
      null,
      5,
      {},
      { deviceId: "not-a-uuid" },
      { warehouseRef: "" },
    ]) {
      expect(resolveOf(b("store_barrier_unprovable", { subject: subject as never }))).toEqual({
        kind: "none",
      });
    }
  });
  test("an unknown future code has no link", () => {
    expect(resolveOf({ code: "future_code" as never, storeId: null, subject: undefined })).toEqual({
      kind: "none",
    });
  });
  test("subjectOf names what the barrier is about", () => {
    expect(subjectOf({ subject: { deviceId: DEVICE } })).toEqual({ kind: "device", ref: DEVICE });
    expect(subjectOf({ subject: { warehouseRef: "W" } })).toEqual({ kind: "warehouse", ref: "W" });
    expect(subjectOf({ subject: undefined })).toEqual({ kind: "none", ref: "" });
  });
});

describe("grouping and link gating", () => {
  test("the whole organization first, then each store in the server's order", () => {
    const g = groupBlockers([
      b("store_warehouse_unmapped", { storeId: "s2" }),
      b("connector_not_seen"),
      b("no_live_store", { storeId: "s1" }),
      b("store_warehouse_unmapped", { storeId: "s2" }),
    ]);
    expect(g.map((x) => [x.storeId, x.items.length])).toEqual([
      [null, 1],
      ["s2", 2],
      ["s1", 1],
    ]);
  });
  test("a link shows only where the existing nav model offers the screen", () => {
    expect(allowedLink(`/devices/${DEVICE}`, new Set(["/devices"]))).toBe(`/devices/${DEVICE}`);
    expect(allowedLink(`/devices/${DEVICE}`, new Set())).toBeNull();
    // RT-1750: the VNext device page opens where Devices does.
    const vnextDevice = `/next/network/devices/${DEVICE}`;
    expect(allowedLink(vnextDevice, new Set(["/devices"]))).toBe(vnextDevice);
    expect(allowedLink(vnextDevice, new Set())).toBeNull();
    expect(allowedLink("/erp-connection", new Set(["/erp-connection"]))).toBe("/erp-connection");
    expect(allowedLink("/erp-connection/mappings", new Set())).toBeNull();
    // The mappings page is a child of the one ERP nav entry, so that entry offers it.
    expect(allowedLink("/erp-connection/mappings", new Set(["/erp-connection"]))).toBe(
      "/erp-connection/mappings",
    );
    // RT-1787: Books > Links opens where the mappings screen does.
    expect(allowedLink("/next/books/links", new Set(["/erp-connection"]))).toBe(
      "/next/books/links",
    );
    expect(allowedLink("/next/books/links", new Set(["/inventory"]))).toBeNull();
    expect(allowedLink(undefined, new Set(["/x"]))).toBeNull();
  });
});
