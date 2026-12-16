import { askAccessOf } from "@/components/ai-answer/askAccess";
import { describe, expect, test } from "vitest";

/** RT-1852: the Ask scope as the server decides it (`msx.scope.ts`, `store-scope.ts`). */
type Kind = "all" | "specific";
const T = "t1";
const ctx = (role: string, kind: Kind | null, activeStore: string | null = null) =>
  ({
    active_tenant: { id: T },
    active_role_code: role,
    active_store: activeStore ? { id: activeStore } : null,
    memberships: kind ? [{ tenant_id: T, store_access_kind: kind }] : [],
  }) as never;

describe("askAccessOf", () => {
  test("no context or no membership of the tenant: no access, never tenant-wide", () => {
    expect(askAccessOf(undefined, T)).toMatchObject({ tenantWide: false, onlyStoreId: null });
    expect(askAccessOf(ctx("owner", null), T)).toMatchObject({
      membership: undefined,
      tenantWide: false,
    });
    expect(askAccessOf(ctx("owner", "all"), "t2").membership).toBeUndefined();
  });

  test("owner and tenant_admin are widened past the active store", () => {
    for (const role of ["owner", "tenant_admin"]) {
      expect(askAccessOf(ctx(role, "all", "s1"), T)).toMatchObject({
        tenantWide: true,
        onlyStoreId: null,
      });
      expect(askAccessOf(ctx(role, "specific", "s1"), T)).toMatchObject({
        tenantWide: false,
        onlyStoreId: null,
      });
    }
  });

  test("any other role is narrowed to the active store, whatever its access kind", () => {
    for (const kind of ["all", "specific"] as const) {
      expect(askAccessOf(ctx("store_manager", kind, "s1"), T)).toMatchObject({
        tenantWide: false,
        onlyStoreId: "s1",
      });
    }
  });

  test("with no active store the membership's access kind decides", () => {
    expect(askAccessOf(ctx("store_manager", "all"), T).tenantWide).toBe(true);
    expect(askAccessOf(ctx("store_manager", "specific"), T).tenantWide).toBe(false);
  });
});
