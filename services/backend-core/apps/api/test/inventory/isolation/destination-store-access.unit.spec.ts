/**
 * RTV-52 — the destination store of a transfer: one rule for every kind of caller, failing closed when the
 * caller's store access was not resolved.
 */
import { NotFoundException } from "@nestjs/common";

import type { ResolvedContext } from "../../../src/context/types";
import { authorizeDestinationStoreAccess } from "../../../src/inventory/destination-store-access";

const SOURCE = "11111111-aaaa-4aaa-8aaa-525252525252";
const DESTINATION = "22222222-aaaa-4aaa-8aaa-525252525252";

const ctx = (over: Partial<ResolvedContext>): ResolvedContext => ({
  userId: "33333333-aaaa-4aaa-8aaa-525252525252",
  tenantId: "44444444-aaaa-4aaa-8aaa-525252525252",
  storeId: null,
  isPlatformAdmin: false,
  source: "session",
  ...over,
});

describe("authorizeDestinationStoreAccess", () => {
  it.each<[string, Partial<ResolvedContext>]>([
    ["a session with access to all stores", { storeAccess: { kind: "all" } }],
    ["the same session active in the source store", { storeId: SOURCE, storeAccess: { kind: "all" } }],
    ["a session granted the destination", { storeAccess: { kind: "specific", storeIds: [SOURCE, DESTINATION] } }],
  ])("admits %s", (_name, over) => {
    expect(() => authorizeDestinationStoreAccess(ctx(over), DESTINATION)).not.toThrow();
  });

  it.each<[string, Partial<ResolvedContext>]>([
    ["a token with no store", { source: "token" }],
    ["a token bound to the source store", { source: "token", storeId: SOURCE }],
    ["a session with unresolved access", {}],
    ["a session granted only the source", { storeAccess: { kind: "specific", storeIds: [SOURCE] } }],
  ])("answers a non-disclosing 404 to %s", (_name, over) => {
    expect(() => authorizeDestinationStoreAccess(ctx(over), DESTINATION)).toThrow(NotFoundException);
  });
});
