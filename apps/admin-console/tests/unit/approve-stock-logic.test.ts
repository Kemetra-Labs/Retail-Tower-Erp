import type { OnHand } from "@/lib/inventory-queries";
import type { ProductStockLevels } from "@/lib/stock-level-queries";
import { type ReadOf, approveStockNotes } from "@/stock-core/approveStockLogic";
import { describe, expect, test } from "vitest";

/** RT-1806 D2: the approve hint's rules, without React. */

const STORE = "s-1";
const OTHER = "s-2";
const A = "p-a";
const STATUSES = [
  "sellable",
  "quality_hold",
  "recall_hold",
  "expired",
  "return_inspection",
  "damaged",
] as const;

function hand(sellable: string, available: string, over: Partial<OnHand> = {}): OnHand {
  return {
    storeId: STORE,
    productId: A,
    quantity: sellable,
    negativeBalance: sellable.startsWith("-"),
    sellableQuantity: sellable,
    statusQuantities: STATUSES.map((inventoryStatus) => ({
      inventoryStatus,
      quantity: inventoryStatus === "sellable" ? sellable : "0",
    })),
    availability: {
      primaryLocationId: "l",
      primarySellable: sellable,
      expiredTrackedSellable: "0",
      activeReserved: "0",
      safetyProtection: "0",
      availableToSell: available,
      inTransitInbound: "0",
      inTransitOutbound: "0",
      onOrder: null,
    },
    ...over,
  } as OnHand;
}

const lvl = (reorderLevel: string, criticalLevel: string | null) => ({
  reorderLevel,
  criticalLevel,
  updatedAt: "2026-12-01T00:00:00Z",
});

function levels(
  tenant: ReturnType<typeof lvl> | null,
  stores: { storeId: string; reorderLevel: string; criticalLevel: string | null }[] = [],
): ProductStockLevels {
  return {
    productId: A,
    tenantLevel: tenant,
    storeLevels: stores.map((s) => ({ ...s, updatedAt: "2026-12-01T00:00:00Z" })),
  } as ProductStockLevels;
}

const line = (quantity: string) => ({ tenantProductRef: A, quantity });

function run(
  lines: ReturnType<typeof line>[],
  stock: ReadOf<OnHand>,
  level: ReadOf<ProductStockLevels>,
) {
  return approveStockNotes(lines, STORE, new Map([[A, stock]]), new Map([[A, level]]));
}

describe("approveStockNotes", () => {
  test("a tracked product's lines are summed before comparing", () => {
    expect(run([line("3"), line("4.5")], hand("10", "7"), levels(null))).toEqual([
      { kind: "short", productId: A, quantity: "7.5", available: "7" },
    ]);
  });

  test("equal to Available To Sell is not short", () => {
    expect(run([line("7")], hand("10", "7"), levels(null))).toEqual([]);
  });

  test("bands are strict (LS-2): at the level is fine, below is low", () => {
    expect(run([line("5")], hand("10", "10"), levels(lvl("5", null)))).toEqual([]);
    expect(run([line("5.0001")], hand("10", "10"), levels(lvl("5", null)))).toEqual([
      { kind: "low", productId: A, after: "4.9999", level: "5" },
    ]);
  });

  test("critical only when the level has a critical level", () => {
    expect(run([line("9")], hand("10", "10"), levels(lvl("5", "2")))).toEqual([
      { kind: "critical", productId: A, after: "1", level: "2" },
    ]);
    expect(run([line("9")], hand("10", "10"), levels(lvl("5", null)))).toEqual([
      { kind: "low", productId: A, after: "1", level: "5" },
    ]);
  });

  test("a store level replaces the tenant level as a pair, a null critical included", () => {
    const both = levels(lvl("5", "3"), [
      { storeId: STORE, reorderLevel: "4", criticalLevel: null },
    ]);
    expect(run([line("9")], hand("10", "10"), both)).toEqual([
      { kind: "low", productId: A, after: "1", level: "4" },
    ]);
    const elsewhere = levels(lvl("5", "3"), [
      { storeId: OTHER, reorderLevel: "40", criticalLevel: null },
    ]);
    expect(run([line("8")], hand("10", "10"), elsewhere)).toEqual([
      { kind: "critical", productId: A, after: "2", level: "3" },
    ]);
  });

  test("the projection can go below zero; it reads exactly", () => {
    expect(run([line("3")], hand("-1", "-1"), levels(lvl("1", null)))).toEqual([
      { kind: "short", productId: A, quantity: "3", available: "-1" },
    ]);
  });

  test("not known: a failed on-hand read, a failed level read, or a value that does not parse", () => {
    const unknown = [{ kind: "unknown", productId: A }];
    expect(run([line("1")], "failed", levels(null))).toEqual(unknown);
    expect(run([line("1")], hand("10", "10"), "failed")).toEqual(unknown);
    expect(run([line("1"), line("x")], hand("10", "10"), levels(null))).toEqual(unknown);
    expect(run([line("1.00001")], hand("10", "10"), levels(null))).toEqual(unknown);
    expect(run([line("1")], hand("10", "10"), levels(lvl("5", "bad")))).toEqual(unknown);
  });

  test("sold out (every figure zero): still short, since the reservation takes from Available To Sell", () => {
    expect(run([line("1")], hand("0", "0"), levels(lvl("5", null)))).toEqual([
      { kind: "short", productId: A, quantity: "1", available: "0" },
    ]);
  });

  test("any recorded figure makes the pair touched: in transit alone is banded, all zero is not", () => {
    const allZero = hand("0", "5");
    const inbound = hand("0", "5");
    inbound.availability = { ...inbound.availability, inTransitInbound: "3" };
    expect(run([line("1")], allZero, levels(lvl("5", null)))).toEqual([
      { kind: "unknown", productId: A },
    ]);
    expect(run([line("1")], inbound, levels(lvl("5", null)))).toEqual([
      { kind: "low", productId: A, after: "-1", level: "5" },
    ]);
  });

  test("while a read is loading nothing is said", () => {
    expect(run([line("1")], undefined, levels(null))).toBeNull();
    expect(run([line("1")], hand("10", "10"), undefined)).toBeNull();
  });
});
