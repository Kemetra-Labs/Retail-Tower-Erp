/**
 * RT-1696 — `Tier0CallerScope` takes the store decision and the role from ONE membership read
 * (`ManagerSalesScope.assertAllowedWithRole`), so a concurrent role change cannot pair one role's
 * store scope with another role.
 */
import { NotFoundException } from "@nestjs/common";

import type { ResolvedContext } from "../../../src/context";
import type { ManagerSalesScope } from "../../../src/ai/manager-sales/msx.scope";
import { Tier0CallerScope } from "../../../src/ai/tier0/scope";

const TENANT = "0191e540-0000-7000-8000-000000000001";
const ctx = { tenantId: TENANT, storeId: "0191e540-0000-7000-8000-0000000000a1" } as unknown as ResolvedContext;

function scopeReturning(role: string | null): { scope: Tier0CallerScope; calls: number[] } {
  const calls: number[] = [];
  const sales = {
    async assertAllowedWithRole(c: ResolvedContext) {
      calls.push(1);
      return { ctx: { ...c, storeId: null }, role };
    },
  } as unknown as ManagerSalesScope;
  return { scope: new Tier0CallerScope(sales), calls };
}

describe("Tier0CallerScope", () => {
  it("returns the context and the role of the same single read", async () => {
    const { scope, calls } = scopeReturning("owner");
    const out = await scope.assertAllowed(ctx, TENANT, [], ["owner", "store_manager"]);
    expect(out.role).toBe("owner");
    expect(out.ctx.storeId).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it.each([null, "cashier"])("a role %s outside the feature's roles is the 404", async (role) => {
    const { scope } = scopeReturning(role);
    await expect(scope.assertAllowed(ctx, TENANT, [], ["owner", "store_manager"])).rejects.toBeInstanceOf(NotFoundException);
  });
});
