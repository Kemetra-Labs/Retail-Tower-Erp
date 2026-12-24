/** RTV-58: only a checked staff member opens a tenant through `withStaffTenantCtx`. */
import type { Pool } from "pg";

import type { Principal } from "../../src/auth";
import type { MembershipRepository } from "../../src/context";
import { StaffCaller } from "../../src/platform-support-sessions/staff-caller";
import { withStaffTenantCtx } from "../../src/platform-support-sessions/support-session.lifecycle";

const USER = "0a000000-0000-7000-8000-000000000001";
const TENANT = "0b000000-0000-7000-8000-000000000001";
const session = { kind: "session", userId: USER } as Principal;

function memberships(isPlatformAdmin: boolean) {
  const lookup = jest.fn(async () => isPlatformAdmin);
  return { lookup, repository: { isPlatformAdmin: lookup } as unknown as MembershipRepository };
}

describe("StaffCaller.check", () => {
  it.each([
    ["nobody", undefined],
    ["a token", { kind: "token", userId: USER } as unknown as Principal],
  ])("answers 401 for %s without looking the user up", async (_name, principal) => {
    const { lookup, repository } = memberships(true);
    await expect(StaffCaller.check(repository, principal)).rejects.toMatchObject({ status: 401 });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("answers 403 for a signed-in user who is not staff", async () => {
    await expect(StaffCaller.check(memberships(false).repository, session)).rejects.toMatchObject({
      status: 403,
      response: { code: "forbidden" },
    });
  });

  it("gives the staff member's id", async () => {
    expect((await StaffCaller.check(memberships(true).repository, session)).userId).toBe(USER);
  });
});

it("the door takes no look-alike, and opens no connection for one", () => {
  const connect = jest.fn();
  // @ts-expect-error an object with a userId is not a checked staff member
  expect(() => withStaffTenantCtx({ connect } as unknown as Pool, { userId: USER }, TENANT, jest.fn())).toThrow(TypeError);
  expect(connect).not.toHaveBeenCalled();
});
