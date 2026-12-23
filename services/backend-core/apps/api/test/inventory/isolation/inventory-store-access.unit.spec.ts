/**
 * RTV-34 — the store check shared by the store-scoped inventory routes
 * (movements, on-hand, locations, counts, status moves, relocations and count
 * sessions): one rule for every principal, failing closed when the caller's
 * store access was not resolved.
 */
import "reflect-metadata";

import { NotFoundException } from "@nestjs/common";

import type { ResolvedContext } from "../../../src/context/types";
import { authorizeInventoryStore } from "../../../src/inventory/inventory.controller";

const STORE = "11111111-aaaa-4aaa-8aaa-343434343434";
const OTHER = "22222222-aaaa-4aaa-8aaa-343434343434";

const ctx = (over: Partial<ResolvedContext>): ResolvedContext => ({
  userId: "33333333-aaaa-4aaa-8aaa-343434343434",
  tenantId: "44444444-aaaa-4aaa-8aaa-343434343434",
  storeId: null,
  isPlatformAdmin: false,
  source: "session",
  ...over,
});

describe("authorizeInventoryStore", () => {
  it.each<[string, Partial<ResolvedContext>]>([
    ["a token bound to the store", { source: "token", storeId: STORE }],
    ["a session with access to all stores", { storeAccess: { kind: "all" } }],
    ["a session granted the store", { storeAccess: { kind: "specific", storeIds: [STORE] } }],
    ["a session active in the store", { storeId: STORE, storeAccess: { kind: "all" } }],
  ])("admits %s", (_name, over) => {
    expect(() => authorizeInventoryStore(ctx(over), STORE)).not.toThrow();
  });

  it.each<[string, Partial<ResolvedContext>]>([
    ["a token with no store", { source: "token" }],
    ["a token bound to another store", { source: "token", storeId: OTHER }],
    ["a session with unresolved access", {}],
    ["a session granted another store", { storeAccess: { kind: "specific", storeIds: [OTHER] } }],
    ["a session active in another store", { storeId: OTHER, storeAccess: { kind: "all" } }],
  ])("answers a non-disclosing 404 to %s", (_name, over) => {
    expect(() => authorizeInventoryStore(ctx(over), STORE)).toThrow(NotFoundException);
  });
});
