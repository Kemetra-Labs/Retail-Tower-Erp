import { copyFor } from "@/next/copy";
import { allScopeLabel, allScopeRow, scopeLabel } from "@/next/frame/scopeLabel";
import type { ScopeInfo } from "@/next/types";
import { scopeOf } from "@/shell/NextArea";
import { describe, expect, test } from "vitest";

/**
 * RT-1726 (RT-1725 C5): one scope label for the pill, the "Showing" line, the switcher's first row,
 * the announcement and the toast. A store-limited member with no active store reads "My stores · N"
 * («متاجري · N»), never "All stores"; N is the server grant, never guessed. RT-1777 moved the
 * Arabic from «فروعي» to «متاجري», the UX-12 store term the shared catalog uses.
 */
const base: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};
const mine = (n: number | null): ScopeInfo => ({
  ...base,
  kind: "mine",
  limited: true,
  accessCount: n,
});
const store: ScopeInfo = { ...base, storeId: "s1", storeName: "Maadi", kind: "store" };

describe.each(["en", "ar"] as const)("scope label (%s)", (locale) => {
  const c = copyFor(locale);

  test("tenant: all stores, no count", () => {
    expect(scopeLabel(base, c)).toEqual({ name: c.allStores, count: null });
    expect(allScopeRow(base, c)).toBe(c.allStores);
  });

  test.each([0, 1, 2])("mine with %i stores: My stores and the grant size", (n) => {
    expect(scopeLabel(mine(n), c)).toEqual({ name: c.myStores, count: n });
    expect(allScopeRow(mine(n), c)).toBe(`${c.myStores} — ${n} ${c.storesWord}`);
  });

  test("mine with an unknown grant shows no number", () => {
    expect(scopeLabel(mine(null), c)).toEqual({ name: c.myStores, count: null });
    expect(allScopeRow(mine(null), c)).toBe(c.myStores);
  });

  test("an active store is named, and a limited member's 'all' is still My stores", () => {
    expect(scopeLabel(store, c)).toEqual({ name: "Maadi", count: null });
    const limitedInStore: ScopeInfo = { ...store, limited: true, accessCount: 2 };
    expect(scopeLabel(limitedInStore, c).name).toBe("Maadi");
    expect(allScopeLabel(limitedInStore, c)).toEqual({ name: c.myStores, count: 2 });
  });
});

test("the copy: «متاجري» and 'My stores'", () => {
  expect(copyFor("ar").myStores).toBe("متاجري");
  expect(copyFor("en").myStores).toBe("My stores");
});

describe("scopeOf (the adapter's scope, from the server context)", () => {
  test("all-store access with no active store is the tenant scope", () => {
    expect(scopeOf(null, "all", undefined)).toEqual(base);
  });

  test("a store-limited member with no active store is 'mine', counted by the grant", () => {
    expect(scopeOf(null, "specific", ["s1", "s2"])).toEqual(mine(2));
    expect(scopeOf(undefined, "specific", [])).toEqual(mine(0));
  });

  test("an unread grant is never counted", () => {
    expect(scopeOf(null, "specific", undefined).accessCount).toBeNull();
  });

  test("an active store wins, and keeps the limited flag", () => {
    expect(scopeOf({ id: "s1", name: "Maadi" }, "specific", ["s1"])).toEqual({
      storeId: "s1",
      storeName: "Maadi",
      kind: "store",
      limited: true,
      accessCount: 1,
    });
  });

  test("unknown access (not loaded) is not treated as limited", () => {
    expect(scopeOf(null, undefined, ["s1"])).toEqual(base);
  });
});
