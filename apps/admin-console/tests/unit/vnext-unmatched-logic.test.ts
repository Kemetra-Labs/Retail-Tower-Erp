import { viewOf, workspaceLinks } from "@/next/products/logic";
import {
  DEFAULT_UNMATCHED,
  bulkCounts,
  canCreateFromUnmatched,
  groupOf,
  isDefaultUnmatched,
  unmatchedFromSearch,
  unmatchedParams,
  unmatchedToSearch,
} from "@/next/products/unmatchedLogic";
import { describe, expect, test } from "vitest";

/** RT-1742 (S4) the Unmatched barcodes view's pure rules. */
const S = "11111111-1111-4111-8111-111111111111";

describe("route and links", () => {
  test("unmatched is a view of the workspace", () => {
    expect(viewOf("unmatched")).toBe("unmatched");
    expect(viewOf("other")).toBe("catalog");
  });
  test("the classic unmatched link is gone; import stays (brands is a view since RT-1743)", () => {
    const all = new Set(["/catalog/import", "/catalog/brands", "/unknown-items"]);
    expect(workspaceLinks(all).map(([to]) => to)).toEqual(["/catalog/import"]);
  });
});

describe("filters in the URL", () => {
  test("defaults: pending, newest first, no source, not grouped; the plain URL", () => {
    const f = unmatchedFromSearch(new URLSearchParams());
    expect(f).toEqual(DEFAULT_UNMATCHED);
    expect(unmatchedToSearch(f).toString()).toBe("");
    expect(isDefaultUnmatched(f)).toBe(true);
  });
  test("values outside the contract's enums read as the default", () => {
    const f = unmatchedFromSearch(new URLSearchParams("status=gone&sort=x&group=tenant"));
    expect(f).toEqual(DEFAULT_UNMATCHED);
  });
  test("round trip, the source system verbatim", () => {
    const f = {
      status: "dismissed",
      source: " POS 01 ",
      sort: "store",
      group: "source_system",
    } as const;
    const back = unmatchedFromSearch(unmatchedToSearch(f));
    expect(back).toEqual(f);
    expect(isDefaultUnmatched(back)).toBe(false);
  });
});

describe("AC2 the list request", () => {
  test("All stores: no store_id; only the filters that are set", () => {
    expect(unmatchedParams(DEFAULT_UNMATCHED, null)).toEqual({
      status: "pending",
      sort: "age_desc",
    });
  });
  test("a store in scope is sent as store_id, with source and grouping", () => {
    const f = { status: "resolved", source: "pos", sort: "age_asc", group: "store" } as const;
    expect(unmatchedParams(f, S)).toEqual({
      status: "resolved",
      sort: "age_asc",
      store_id: S,
      source_system: "pos",
      group_by: "store",
    });
  });
});

describe("roles, groups and bulk outcomes", () => {
  test("create stays classic, owner and organization admin only (S4-D1 option A)", () => {
    expect(canCreateFromUnmatched("owner")).toBe(true);
    expect(canCreateFromUnmatched("tenant_admin")).toBe(true);
    expect(canCreateFromUnmatched("store_manager")).toBe(false);
    expect(canCreateFromUnmatched(null)).toBe(false);
  });
  test("group keys", () => {
    const row = { store_id: S.toUpperCase(), source_system: null };
    expect(groupOf(row, "")).toBeNull();
    expect(groupOf(row, "store")).toBe(S);
    expect(groupOf(row, "source_system")).toBe("");
  });
  test("each outcome is counted as it is", () => {
    expect(
      bulkCounts([
        { id: "a", outcome: "dismissed" },
        { id: "b", outcome: "already_reconciled" },
        { id: "c", outcome: "not_found" },
        { id: "d", outcome: "dismissed" },
      ]),
    ).toEqual({ dismissed: 2, alreadyReconciled: 1, notFound: 1, unanswered: 0 });
  });
  test("an id that was sent but has no outcome is counted as unanswered, never as done", () => {
    expect(bulkCounts([{ id: "a", outcome: "dismissed" }], ["a", "b", "c"])).toEqual({
      dismissed: 1,
      alreadyReconciled: 0,
      notFound: 0,
      unanswered: 2,
    });
  });
});
